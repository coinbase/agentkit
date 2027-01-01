import { decodeFunctionData, encodeFunctionData, erc20Abi, parseEventLogs, type Hex } from "viem";
import { z } from "zod";
import { sanitizeOnchainMetadata } from "../../utils";
import { EvmWalletProvider } from "../../wallet-providers";
import {
  MAX_HEAT_TOKENS,
  MAX_NEW_TOKENS,
  MAX_RESPONSE_BYTES,
  MAX_SWAP_GAS,
  REGISTER_WINDOW_MS,
  REQUEST_TIMEOUT_MS,
  ROBINHOOD_CHAIN_ID,
  ROUTER_CONTRACTS,
  TRNCH_API,
  USDG,
} from "./constants";
import { BuiltSwapSchema } from "./schemas";

/** What the caller asked for, computed from the action input and the chain, never from the API. */
export interface SwapIntent {
  /** Token the wallet pays with. */
  tokenIn: Hex;
  /** Token the wallet receives. Null for a buy by tokenId: it is then read from the simulation. */
  tokenOut: Hex | null;
  /** The most the wallet may spend, in atomic units. */
  maxAmountIn: bigint;
  slippageBps: number;
}

/** A swap whose every field was checked against the intent. */
export interface CheckedSwap {
  router: string;
  approval: { to: Hex; data: Hex } | null;
  tx: { to: Hex; data: Hex; value: bigint; gas: bigint | undefined };
  minAmountOut: bigint;
}

/**
 * Reads a response body, refusing anything above the size cap.
 *
 * @param response - The fetch response.
 * @returns The body as text.
 */
async function readCapped(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error("response too large");
    }
    text += decoder.decode(value, { stream: true });
  }
}

/**
 * Calls the TRNCH API: explicit timeout, redirects refused, response size capped and shape checked.
 *
 * @param schema - Schema of the expected body. Unknown fields are dropped.
 * @param path - API path.
 * @param init - Fetch options.
 * @param init.method - HTTP method.
 * @param init.body - JSON body.
 * @param key - API key.
 * @returns The parsed body.
 */
export async function trnchRequest<T extends z.ZodTypeAny>(
  schema: T,
  path: string,
  init: { method?: "GET" | "POST"; body?: string } = {},
  key?: string,
): Promise<z.output<T>> {
  const endpoint = path.split("?")[0];
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key) headers.authorization = `Bearer ${key}`;
  const response = await fetch(`${TRNCH_API}${path}`, {
    ...init,
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await readCapped(response);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`TRNCH ${endpoint} ${response.status}: not JSON`);
  }
  if (!response.ok) {
    const reason = (body as { error?: unknown } | null)?.error;
    const detail = typeof reason === "string" ? sanitizeOnchainMetadata(reason, 200) : "refused";
    throw new Error(`TRNCH ${endpoint} ${response.status}: ${detail}`);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new Error(`TRNCH ${endpoint}: unexpected response`);
  return parsed.data;
}

/**
 * Checks that a message is exactly the TRNCH registration text for this wallet, issued just now.
 * The wallet signs nothing else.
 *
 * @param message - The message returned by the API.
 * @param wallet - The wallet that would sign.
 * @param now - Current time in milliseconds.
 * @returns True when the message can be signed.
 */
export function isRegisterMessage(message: string, wallet: string, now = Date.now()): boolean {
  const issued = /\nIssued at: (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)\n/.exec(message)?.[1];
  if (!issued) return false;
  const age = now - Date.parse(issued);
  if (!(Math.abs(age) <= REGISTER_WINDOW_MS)) return false;
  const expected = [
    "TRNCH Bot API key",
    `Wallet: ${wallet.toLowerCase()}`,
    `Issued at: ${issued}`,
    "Domain: trnch.fun",
    `Chain ID: ${ROBINHOOD_CHAIN_ID}`,
    "This signature only creates an API key. It moves no funds.",
  ].join("\n");
  return message === expected;
}

/**
 * Checks a swap built by the API against what the caller asked for.
 * The approval is decoded, checked, then encoded again here.
 *
 * @param built - The API response.
 * @param intent - What the caller asked for.
 * @param wallet - The wallet that would send.
 * @returns The transactions to send.
 */
export function checkBuiltSwap(
  built: z.output<typeof BuiltSwapSchema>,
  intent: SwapIntent,
  wallet: string,
): CheckedSwap {
  const contracts = ROUTER_CONTRACTS.get(built.router);
  if (!contracts) throw new Error("refused: unknown router");
  if (String(built.chainId) !== ROBINHOOD_CHAIN_ID) throw new Error("refused: wrong chain");
  if (built.from.toLowerCase() !== wallet.toLowerCase()) throw new Error("refused: wrong sender");
  if (built.tx.to.toLowerCase() !== contracts.target)
    throw new Error("refused: unknown swap contract");
  // Both directions pay with an ERC-20: the swap never carries native value.
  if (BigInt(built.tx.value ?? "0") !== 0n) throw new Error("refused: unexpected native value");
  const gas = built.tx.gas ? BigInt(built.tx.gas) : undefined;
  if (gas !== undefined && gas > MAX_SWAP_GAS) throw new Error("refused: gas limit too high");

  const quoted = BigInt(built.quote.amountOut);
  const minAmountOut = (quoted * BigInt(10_000 - intent.slippageBps)) / 10_000n;
  if (minAmountOut <= 0n) throw new Error("refused: empty quote");

  return {
    router: built.router,
    approval: built.approval ? checkApproval(built.approval, intent, contracts.spenders) : null,
    tx: { to: built.tx.to as Hex, data: built.tx.data as Hex, value: 0n, gas },
    minAmountOut,
  };
}

/**
 * Checks an approval: the token paid, a known spender, at most the amount asked.
 *
 * @param approval - The approval returned by the API.
 * @param approval.to - The contract it calls.
 * @param approval.data - Its calldata.
 * @param intent - What the caller asked for.
 * @param spenders - The spenders allowed for the chosen router.
 * @returns The approval, encoded here.
 */
function checkApproval(
  approval: { to: string; data: string },
  intent: SwapIntent,
  spenders: readonly string[],
): { to: Hex; data: Hex } {
  if (approval.to.toLowerCase() !== intent.tokenIn.toLowerCase())
    throw new Error("refused: approval on another token");
  let call: ReturnType<typeof decodeFunctionData<typeof erc20Abi>>;
  try {
    call = decodeFunctionData({ abi: erc20Abi, data: approval.data as Hex });
  } catch {
    throw new Error("refused: unreadable approval");
  }
  if (call.functionName !== "approve") throw new Error("refused: not an approval");
  const [spender, amount] = call.args;
  if (!spenders.includes(spender.toLowerCase())) throw new Error("refused: unknown spender");
  if (amount > intent.maxAmountIn) throw new Error("refused: approval above the amount asked");
  return {
    to: intent.tokenIn,
    data: encodeFunctionData({
      abi: erc20Abi,
      functionName: "approve",
      args: [spender, amount],
    }),
  };
}

/**
 * Runs the approval and the swap in a simulation (eth_simulateV1) and checks what really moves:
 * the wallet spends at most the amount asked and receives at least the quote minus slippage.
 * This holds for any router calldata, at the simulated block. The on-chain minimum inside the calldata is the router's.
 *
 * @param walletProvider - The wallet provider.
 * @param swap - The checked swap.
 * @param intent - What the caller asked for.
 * @returns The token received and the simulated amounts.
 */
export async function simulateSwap(
  walletProvider: EvmWalletProvider,
  swap: CheckedSwap,
  intent: SwapIntent,
): Promise<{ tokenOut: Hex; amountIn: bigint; amountOut: bigint }> {
  const account = walletProvider.getAddress() as Hex;
  const sends = [
    ...(swap.approval ? [swap.approval] : []),
    { to: swap.tx.to, data: swap.tx.data, value: 0n },
  ];
  const balanceOf = (token: Hex) => ({
    to: token,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [account] }),
  });
  const run = async (tokens: Hex[]) => {
    const reads = tokens.map(balanceOf);
    const { results } = await walletProvider
      .getPublicClient()
      .simulateCalls({ account, calls: [...reads, ...sends, ...reads] });
    if (results.length !== reads.length * 2 + sends.length)
      throw new Error("refused: incomplete simulation");
    if (results.some(r => r.status !== "success"))
      throw new Error("refused: the swap fails in simulation");
    const read = (i: number) => BigInt(results[i].data as Hex);
    return {
      change: tokens.map((_, i) => read(reads.length + sends.length + i) - read(i)),
      logs: results[reads.length + sends.length - 1].logs ?? [],
    };
  };

  let tokenOut = intent.tokenOut;
  if (!tokenOut) {
    // Buy by opaque id: the token is the one the wallet receives.
    const { logs } = await run([intent.tokenIn]);
    const received = new Set(
      parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs })
        .filter(log => log.args.to.toLowerCase() === account.toLowerCase())
        .map(log => log.address.toLowerCase() as Hex)
        .filter(token => token !== USDG),
    );
    if (received.size !== 1) throw new Error("refused: the token received is not clear");
    [tokenOut] = received;
  }

  const { change } = await run([intent.tokenIn, tokenOut]);
  const amountIn = -change[0];
  const amountOut = change[1];
  if (amountIn > intent.maxAmountIn) throw new Error("refused: the swap spends more than asked");
  if (amountOut < swap.minAmountOut)
    throw new Error("refused: the wallet would receive less than the minimum");
  return { tokenOut, amountIn, amountOut };
}

/**
 * Sends a transaction and waits until it succeeds on chain.
 *
 * @param walletProvider - The wallet provider.
 * @param label - What the transaction is, for the error.
 * @param tx - The transaction.
 * @returns The transaction hash.
 */
export async function sendAndConfirm(
  walletProvider: EvmWalletProvider,
  label: string,
  tx: Parameters<EvmWalletProvider["sendTransaction"]>[0],
): Promise<Hex> {
  const hash = await walletProvider.sendTransaction(tx);
  const receipt = await walletProvider.waitForTransactionReceipt(hash);
  // Smart wallets report "complete".
  if (receipt?.status !== "success" && receipt?.status !== "complete")
    throw new Error(`${label} ${hash} failed on chain`);
  return hash;
}

/**
 * Cuts a feed to the number of tokens an agent can use.
 *
 * @param feed - The parsed feed.
 * @param feed.heat - Screened tokens, best first.
 * @param feed.new - Tokens not screened yet.
 * @returns The feed, cut.
 */
export function capFeed<A, B, F extends { heat: A[]; new: B[] }>(feed: F): F {
  return {
    ...feed,
    heat: feed.heat.slice(0, MAX_HEAT_TOKENS),
    new: feed.new.slice(0, MAX_NEW_TOKENS),
  };
}
