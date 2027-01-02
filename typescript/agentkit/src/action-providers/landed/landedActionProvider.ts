import { randomUUID } from "crypto";
import { z } from "zod";
import { encodeFunctionData, erc20Abi, Hex, isAddress, parseUnits, TransactionRequest } from "viem";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { EvmWalletProvider } from "../../wallet-providers";
import { sanitizeOnchainMetadata } from "../../utils";
import {
  LANDED_API_URL,
  LANDED_ASSETS_TTL_MS,
  LANDED_MAX_RESPONSE_BYTES,
  LANDED_REQUEST_TIMEOUT_MS,
  NETWORK_ID_TO_LANDED_CHAIN,
  TX_HASH_PLACEHOLDER,
} from "./constants";
import { GetCheapestSwapQuoteSchema, GetSwapStatusSchema, SwapOrBridgeSchema } from "./schemas";
import {
  LandedAsset,
  LandedEnvelope,
  LandedOrder,
  LandedQuote,
  LandedQuoteResult,
  LandedStatus,
  LandedStepTransaction,
} from "./types";

const NATIVE_TOKEN_ALIAS = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const MAX_ERROR_LENGTH = 300;

/**
 * Configuration for the LandedActionProvider.
 */
export interface LandedActionProviderConfig {
  /**
   * A Landed API key. Optional: quotes, swaps funded by signing and status checks work without one.
   * With a key, swaps funded by a deposit address are made as tracked orders, safe to retry.
   */
  apiKey?: string;

  /**
   * The base URL of the Landed API. Defaults to the public API. Must use https.
   */
  baseUrl?: string;
}

/**
 * What one swap_or_bridge call sent, kept against its idempotency key.
 */
interface Payment {
  transactionHashes: Hex[];
  provider?: string;
  trackingId?: string;
  orderId?: string;
}

/**
 * An error from the Landed API, with its machine-readable reason.
 */
class LandedApiError extends Error {
  /**
   * Constructor for the LandedApiError.
   *
   * @param message - What went wrong.
   * @param reason - The API's reason code, when it gave one.
   * @param status - The HTTP status.
   */
  constructor(
    message: string,
    public readonly reason: string | undefined,
    public readonly status: number,
  ) {
    super(message);
  }
}

/**
 * Checks a base URL is https, as requests to it carry the API key and its answers become transactions.
 *
 * @param baseUrl - The URL to check.
 * @returns The URL without trailing slashes.
 */
function secureBaseUrl(baseUrl: string): string {
  if (!URL.canParse(baseUrl) || new URL(baseUrl).protocol !== "https:") {
    throw new Error("Landed baseUrl must be a valid https URL");
  }
  return baseUrl.replace(/\/+$/, "");
}

/**
 * Reads a response's text, and stops as soon as it goes over the limit.
 *
 * @param response - The response to read.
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
    if (size > LANDED_MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new LandedApiError(
        "Landed API returned a response that is too large",
        "RESPONSE_TOO_LARGE",
        response.status,
      );
    }
    text += decoder.decode(value, { stream: true });
  }
}

/**
 * LandedActionProvider prices a swap or bridge across several providers at once and makes it with the
 * agent's EVM wallet, through the Landed API (https://landedfx.com).
 */
export class LandedActionProvider extends ActionProvider<EvmWalletProvider> {
  readonly #apiKey: string | undefined;
  readonly #baseUrl: string;
  #assets: { at: number; list: LandedAsset[] } | undefined;
  // Idempotency keys this provider has sent funds for. Lives as long as the provider does.
  readonly #payments = new Map<string, Payment>();

  /**
   * Constructor for the LandedActionProvider.
   *
   * @param config - Configuration for the provider.
   * @throws If baseUrl is not a valid https URL.
   */
  constructor(config: LandedActionProviderConfig = {}) {
    super("landed", []);
    this.#apiKey = config.apiKey || process.env.LANDED_API_KEY || undefined;
    this.#baseUrl = secureBaseUrl(config.baseUrl || LANDED_API_URL);
  }

  /**
   * Prices a swap or bridge with every provider Landed routes through and returns the cheapest.
   *
   * @param walletProvider - The wallet provider, for the default network.
   * @param args - The input arguments for the action.
   * @returns A JSON string with the best price and the alternatives.
   */
  @CreateAction({
    name: "get_cheapest_swap_quote",
    description: `
This tool prices a token swap or cross-chain bridge with several providers at once, through Landed, and returns the cheapest by what actually arrives after fees and gas.

It takes the following inputs:
- fromToken: The token to send, as a symbol (e.g. 'USDC', 'ETH') or contract address
- fromNetwork: (Optional) The network to send from. Defaults to the wallet's network
- toToken: The token to receive, as a symbol or contract address
- toNetwork: (Optional) The network to receive on. Defaults to fromNetwork
- amount: The amount of fromToken to send, in whole units (e.g. '25' for 25 USDC)
- depositOnly: (Optional) Only price routes paid with one plain transfer to a deposit address

Important notes:
- This only prices the swap. It sends nothing and needs no funds
- Networks are AgentKit network ids such as 'base-mainnet' or 'arbitrum-mainnet'. Non-EVM destinations use Landed chain ids such as 'sol', 'btc' or 'tron'
- Mainnets only
- Use amounts exactly as given, in whole units, never in wei
`,
    schema: GetCheapestSwapQuoteSchema,
  })
  async getCheapestSwapQuote(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof GetCheapestSwapQuoteSchema>,
  ): Promise<string> {
    try {
      const fromChain = args.fromNetwork
        ? this.landedChainOf(args.fromNetwork)
        : this.walletChain(walletProvider);
      const toChain = args.toNetwork ? this.landedChainOf(args.toNetwork) : fromChain;
      const from = await this.resolveAsset(args.fromToken, fromChain);
      const to = await this.resolveAsset(args.toToken, toChain);

      const result = await this.request<LandedQuoteResult>("POST", "/swap/quotes", {
        from: from.key,
        to: to.key,
        amount: args.amount,
        ...(args.depositOnly ? { depositOnly: true } : {}),
      });

      if (!result.best) {
        return this.failure(
          "NO_ROUTE",
          `No provider can swap ${from.key} to ${to.key} for this amount right now`,
          { providerErrors: this.providerErrors(result) },
        );
      }

      return JSON.stringify({
        success: true,
        from: from.key,
        to: to.key,
        amountIn: args.amount,
        best: this.summarizeQuote(result.best),
        alternatives: result.quotes
          .filter(q => q !== result.best && q.provider !== result.best?.provider)
          .map(q => this.summarizeQuote(q)),
        providerErrors: this.providerErrors(result),
        warnings: (result.warnings ?? []).map(w => this.clean(w)),
      });
    } catch (error) {
      return this.failureFrom(error, "Error getting swap quote");
    }
  }

  /**
   * Swaps or bridges tokens from the agent's wallet at the cheapest price Landed finds.
   *
   * @param walletProvider - The wallet provider that sends the tokens.
   * @param args - The input arguments for the action.
   * @returns A JSON string with how to follow the swap.
   */
  @CreateAction({
    name: "swap_or_bridge",
    description: `
This tool swaps or bridges tokens from the wallet at the cheapest price across several providers, through Landed. It sends real funds from the wallet.

It takes the following inputs:
- fromToken: The token to send from the wallet's current network, as a symbol (e.g. 'USDC', 'ETH') or contract address
- toToken: The token to receive, as a symbol or contract address
- toNetwork: (Optional) The network to receive on. Defaults to the wallet's network. A different network makes it a bridge
- amount: The amount of fromToken to send, in whole units (e.g. '25' for 25 USDC)
- recipient: The address that receives toToken on the destination network
- minAmountOut: (Optional) Refuse the swap if less than this much toToken would arrive, in whole units
- slippageBps: (Optional) The maximum slippage, in basis points from 1 to 1000
- depositOnly: (Optional) Only use routes paid with one plain transfer to a deposit address
- idempotencyKey: (Optional) A unique key for this payment. Reuse it when retrying the same payment

Important notes:
- Price it with get_cheapest_swap_quote first and pass minAmountOut from that quote, less a small margin
- Always set recipient explicitly. Never assume it is the wallet's own address on another network
- Refunds go back to this wallet on the sending network
- The swap finishes after this tool returns. Follow it with get_swap_status using the ids it returns
- If the tool fails part-way, read the error before retrying: some transactions may already have been sent
`,
    schema: SwapOrBridgeSchema,
  })
  async swapOrBridge(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof SwapOrBridgeSchema>,
  ): Promise<string> {
    const idempotencyKey = args.idempotencyKey ?? randomUUID();

    // Landed only sees a deposit once it lands, so a quick retry could pay again. Refuse it here.
    const earlier = this.#payments.get(idempotencyKey);
    if (earlier) {
      return JSON.stringify({
        success: true,
        alreadyPaid: true,
        idempotencyKey,
        ...earlier,
        next: "This payment was already sent, so nothing was sent again. Follow it with get_swap_status",
      });
    }
    const payment: Payment = { transactionHashes: [] };
    const sent = payment.transactionHashes;

    try {
      const wallet = walletProvider.getAddress();
      const chainId = Number(walletProvider.getNetwork().chainId);
      const fromChain = this.walletChain(walletProvider);
      const toChain = args.toNetwork ? this.landedChainOf(args.toNetwork) : fromChain;
      const from = await this.resolveAsset(args.fromToken, fromChain);
      const to = await this.resolveAsset(args.toToken, toChain);

      const result = await this.request<LandedQuoteResult>("POST", "/swap/quotes", {
        from: from.key,
        to: to.key,
        amount: args.amount,
        executable: true,
        user: wallet,
        recipient: args.recipient,
        refundTo: wallet,
        ...(args.slippageBps ? { slippageBps: args.slippageBps } : {}),
        ...(args.depositOnly ? { depositOnly: true } : {}),
      });

      const best = result.best;
      if (!best) {
        return this.failure(
          "NO_ROUTE",
          `No provider can swap ${from.key} to ${to.key} for this amount right now`,
          { providerErrors: this.providerErrors(result) },
        );
      }
      if (best.via) {
        return this.failure(
          "TWO_STEP_ROUTE",
          `No single provider takes both coins: the cheapest route goes through ${this.clean(best.via.asset)}. Swap to that first, then from it`,
        );
      }
      if (best.from !== from.key || best.to !== to.key) {
        return this.failure("UNEXPECTED_QUOTE", "Landed returned a quote for a different route");
      }
      if (!best.executable) {
        return this.failure("NOT_EXECUTABLE", "Landed returned a price that cannot be executed");
      }

      const tooLittle = this.belowMinimum(best.minAmountOut ?? best.amountOut, args.minAmountOut);
      if (tooLittle) return tooLittle;

      payment.provider = best.provider;

      if (best.execution === "sign_steps") {
        const transactions = this.transactionsOf(best, wallet, chainId);
        payment.trackingId = best.trackingId;
        let depositTx: Hex | undefined;
        for (const tx of transactions) {
          // Only what the transaction does. Gas and fees are left to the wallet.
          depositTx = await this.submit(walletProvider, idempotencyKey, payment, {
            to: tx.to as Hex,
            data: (tx.data ?? "0x") as Hex,
            value: BigInt(tx.value ?? "0"),
          });
        }
        const trackingId = best.trackingId?.split(TX_HASH_PLACEHOLDER).join(depositTx);
        payment.trackingId = trackingId;

        return JSON.stringify({
          success: true,
          provider: best.provider,
          trackingId,
          transactionHashes: sent,
          from: from.key,
          to: to.key,
          amountIn: best.amountInExact ?? args.amount,
          expectedAmountOut: best.amountOut,
          minAmountOut: best.minAmountOut,
          timeEstimateSec: best.timeEstimateSec ?? null,
          next: "Call get_swap_status with this provider and trackingId to follow it to the end",
        });
      }

      if (best.execution === "send_to_address") {
        if (this.#apiKey) {
          return await this.payOrder(walletProvider, args, from, to, idempotencyKey, payment);
        }
        if (!best.depositAddress || !best.amountInExact || !best.trackingId) {
          return this.failure("UNEXPECTED_QUOTE", "The quote has no address or amount to pay");
        }
        if (best.depositMemo) {
          return this.failure(
            "MEMO_REQUIRED",
            "This route needs a memo with the transfer, which an EVM wallet cannot attach",
          );
        }
        const wrongAmount = this.amountMismatch(from, best.amountInExact, args.amount);
        if (wrongAmount) return wrongAmount;

        payment.trackingId = best.trackingId;
        await this.submit(
          walletProvider,
          idempotencyKey,
          payment,
          this.transferRequest(from, best.depositAddress, best.amountInExact),
        );

        return JSON.stringify({
          success: true,
          provider: best.provider,
          trackingId: best.trackingId,
          depositAddress: best.depositAddress,
          transactionHashes: sent,
          from: from.key,
          to: to.key,
          amountIn: best.amountInExact,
          expectedAmountOut: best.amountOut,
          minAmountOut: best.minAmountOut,
          timeEstimateSec: best.timeEstimateSec ?? null,
          deadline: best.deadline ?? null,
          next: "Call get_swap_status with this provider and trackingId to follow it to the end",
        });
      }

      return this.failure("UNEXPECTED_QUOTE", "Landed returned a quote with no way to fund it");
    } catch (error) {
      return this.failureFrom(error, "Error making swap", {
        idempotencyKey,
        ...(sent.length
          ? {
              transactionHashes: sent,
              warning: this.#payments.has(idempotencyKey)
                ? "A payment may already be on its way. Check the transactions and get_swap_status before trying again. A retry with this idempotencyKey sends nothing"
                : "The last transaction reverted, so it moved nothing. Any earlier ones, such as an approval, went through. It is safe to retry with the same idempotencyKey",
            }
          : {}),
      });
    }
  }

  /**
   * Checks how a swap made with swap_or_bridge is going.
   *
   * @param args - The input arguments for the action.
   * @returns A JSON string with the swap's state.
   */
  @CreateAction({
    name: "get_swap_status",
    description: `
This tool checks how a swap or bridge made with swap_or_bridge is going, through Landed.

It takes the following inputs:
- orderId: (Optional) The orderId swap_or_bridge returned, for swaps made as orders
- provider: (Optional) The provider swap_or_bridge returned, together with trackingId
- trackingId: (Optional) The trackingId swap_or_bridge returned, together with provider

Important notes:
- Give either orderId, or both provider and trackingId
- 'final' is true once the outcome can no longer change. The swap succeeded when state is 'success'
`,
    schema: GetSwapStatusSchema,
  })
  async getSwapStatus(args: z.infer<typeof GetSwapStatusSchema>): Promise<string> {
    try {
      if (args.orderId) {
        if (!this.#apiKey) {
          return this.failure("API_KEY_REQUIRED", "Reading an order needs a Landed API key");
        }
        const order = await this.request<LandedOrder>(
          "GET",
          `/swap/orders/${encodeURIComponent(args.orderId)}`,
        );
        return JSON.stringify({ success: true, ...this.summarizeOrder(order) });
      }

      if (!args.provider || !args.trackingId) {
        return this.failure("BAD_REQUEST", "Give either orderId, or both provider and trackingId");
      }
      if (args.trackingId.includes(TX_HASH_PLACEHOLDER)) {
        return this.failure(
          "BAD_REQUEST",
          `Replace ${TX_HASH_PLACEHOLDER} in trackingId with the hash of the deposit transaction`,
        );
      }

      const query = new URLSearchParams({ provider: args.provider, id: args.trackingId });
      const status = await this.request<LandedStatus>("GET", `/swap/status?${query}`);
      return JSON.stringify({
        success: true,
        provider: this.clean(status.provider),
        trackingId: this.clean(status.id),
        state: this.clean(status.state),
        final: status.final,
        originTxs: status.originTxs,
        destinationTxs: status.destinationTxs,
        amountIn: status.received?.amountIn ?? null,
        amountOut: status.received?.amountOut ?? null,
        refunded: status.received?.refunded ?? null,
      });
    } catch (error) {
      return this.failureFrom(error, "Error getting swap status");
    }
  }

  /**
   * Checks if the action provider supports the given network.
   *
   * @param network - The network to check.
   * @returns True on the EVM mainnets Landed sends from.
   */
  supportsNetwork = (network: Network): boolean =>
    network.protocolFamily === "evm" &&
    !!network.networkId &&
    network.networkId in NETWORK_ID_TO_LANDED_CHAIN;

  /**
   * Makes a tracked order and pays it, once.
   *
   * @param walletProvider - The wallet that pays.
   * @param args - The swap_or_bridge arguments.
   * @param from - The asset sent.
   * @param to - The asset received.
   * @param idempotencyKey - The key that makes a retry return the same order.
   * @param payment - Records what was sent.
   * @returns A JSON string with the order.
   */
  private async payOrder(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof SwapOrBridgeSchema>,
    from: LandedAsset,
    to: LandedAsset,
    idempotencyKey: string,
    payment: Payment,
  ): Promise<string> {
    const wallet = walletProvider.getAddress();
    const order = await this.request<LandedOrder>(
      "POST",
      "/swap/orders",
      {
        from: from.key,
        to: to.key,
        amount: args.amount,
        recipient: args.recipient,
        refundTo: wallet,
        ...(args.minAmountOut ? { minAmountOut: args.minAmountOut } : {}),
        ...(args.slippageBps ? { slippageBps: args.slippageBps } : {}),
      },
      { "Idempotency-Key": idempotencyKey },
    );

    if (order.from !== from.key || order.to !== to.key) {
      return this.failure("UNEXPECTED_ORDER", "Landed returned an order for a different route", {
        orderId: order.orderId,
        idempotencyKey,
      });
    }

    // A retry with the same key returns the same order. Pay it only if nothing has been paid yet.
    if (order.state !== "pending" || order.originTxs.length > 0) {
      return JSON.stringify({
        success: true,
        alreadyPaid: true,
        idempotencyKey,
        ...this.summarizeOrder(order),
        next: "This order was already paid or has moved on, so nothing was sent again. Call get_swap_status with the orderId",
      });
    }

    const ids = { orderId: order.orderId, idempotencyKey };
    const tooLittle = this.belowMinimum(
      order.minAmountOut ?? order.amountOut,
      args.minAmountOut,
      ids,
    );
    if (tooLittle) return tooLittle;
    if (!order.amountInExact) {
      return this.failure("UNEXPECTED_ORDER", "The order has no amount to pay", ids);
    }
    if (order.depositMemo) {
      return this.failure(
        "MEMO_REQUIRED",
        "This route needs a memo with the transfer, which an EVM wallet cannot attach",
        ids,
      );
    }
    const wrongAmount = this.amountMismatch(from, order.amountInExact, args.amount, ids);
    if (wrongAmount) return wrongAmount;

    payment.provider = order.provider;
    payment.orderId = order.orderId;
    await this.submit(
      walletProvider,
      idempotencyKey,
      payment,
      this.transferRequest(from, order.depositAddress, order.amountInExact),
    );

    return JSON.stringify({
      success: true,
      idempotencyKey,
      transactionHashes: payment.transactionHashes,
      ...this.summarizeOrder(order),
      next: "Call get_swap_status with this orderId to follow it to the end",
    });
  }

  /**
   * Checks every step is a plain transaction from this wallet on this network, and flattens them.
   *
   * @param quote - The executable quote.
   * @param wallet - The wallet's address.
   * @param chainId - The wallet's chain id.
   * @returns The transactions to send, in order.
   */
  private transactionsOf(
    quote: LandedQuote,
    wallet: string,
    chainId: number,
  ): LandedStepTransaction[] {
    const steps = quote.steps ?? [];
    if (!steps.length) throw new Error("The quote has no steps to sign");

    const transactions: LandedStepTransaction[] = [];
    for (const step of steps) {
      if (step.kind !== "transaction") {
        throw new Error(
          `The route needs a '${this.clean(step.kind)}' step, which this tool does not sign. Try again with depositOnly`,
        );
      }
      const items = step.items ?? (step.data ? [{ status: step.status, data: step.data }] : []);
      if (!items.length) throw new Error("A step of the quote has no transaction");

      for (const item of items) {
        if (item.status === "complete") continue;
        const tx = item.data;
        if (Number(tx.chainId) !== chainId) {
          throw new Error("A step of the quote is on a different network than the wallet");
        }
        if (tx.from && tx.from.toLowerCase() !== wallet.toLowerCase()) {
          throw new Error("A step of the quote is for a different wallet");
        }
        if (!isAddress(tx.to)) throw new Error("A step of the quote has no valid destination");
        transactions.push(tx);
      }
    }
    if (!transactions.length) throw new Error("The quote has no transactions to send");
    return transactions;
  }

  /**
   * Sends a transaction, records it at once against the idempotency key, and waits for it to succeed.
   *
   * @param walletProvider - The wallet that sends it.
   * @param idempotencyKey - The payment's key.
   * @param payment - Records what was sent.
   * @param request - The transaction.
   * @returns The onchain transaction hash.
   */
  private async submit(
    walletProvider: EvmWalletProvider,
    idempotencyKey: string,
    payment: Payment,
    request: TransactionRequest,
  ): Promise<Hex> {
    const hash = await walletProvider.sendTransaction(request);
    // Recorded before waiting: if the wait fails, the transaction may still land.
    const index = payment.transactionHashes.push(hash) - 1;
    this.#payments.set(idempotencyKey, payment);

    const receipt = await walletProvider.waitForTransactionReceipt(hash);
    if (receipt.status !== "complete" && receipt.status !== "success") {
      // A reverted transaction moved nothing, so a retry is safe.
      this.#payments.delete(idempotencyKey);
      throw new Error(`Transaction ${hash} reverted`);
    }
    // Smart wallets return a user operation hash. Providers follow the real transaction.
    const onchain = (receipt.transactionHash ?? hash) as Hex;
    payment.transactionHashes[index] = onchain;
    return onchain;
  }

  /**
   * Builds the transfer that pays a deposit address.
   *
   * @param asset - The asset to send.
   * @param depositAddress - Where to send it.
   * @param amount - How much, in whole units, to the last digit.
   * @returns The transaction.
   */
  private transferRequest(
    asset: LandedAsset,
    depositAddress: string,
    amount: string,
  ): TransactionRequest {
    if (!isAddress(depositAddress)) throw new Error("The deposit address is not an EVM address");
    const units = parseUnits(amount, asset.decimals);
    if (units <= 0n) throw new Error("The amount to pay is zero");

    return asset.contract
      ? {
          to: asset.contract as Hex,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "transfer",
            args: [depositAddress, units],
          }),
        }
      : { to: depositAddress, value: units };
  }

  /**
   * Refuses when less than the caller's minimum would arrive.
   *
   * @param guaranteed - The least the route says will arrive.
   * @param minimum - The caller's minimum, in whole units.
   * @param extra - More fields for the failure.
   * @returns A failure, or undefined when the route is good enough.
   */
  private belowMinimum(
    guaranteed: number | null,
    minimum: string | null,
    extra: Record<string, unknown> = {},
  ): string | undefined {
    if (!minimum) return undefined;
    if (guaranteed === null || guaranteed < Number(minimum)) {
      return this.failure(
        "BELOW_MIN_AMOUNT_OUT",
        `The best route only guarantees ${guaranteed ?? "an unknown amount"}, below the minimum of ${minimum}. Nothing was sent`,
        extra,
      );
    }
    return undefined;
  }

  /**
   * Refuses to pay a deposit address a different amount from the one asked for.
   *
   * @param asset - The asset sent.
   * @param toPay - The amount Landed says to send.
   * @param asked - The amount the caller asked to send.
   * @param extra - More fields for the failure.
   * @returns A failure, or undefined when they match.
   */
  private amountMismatch(
    asset: LandedAsset,
    toPay: string,
    asked: string,
    extra: Record<string, unknown> = {},
  ): string | undefined {
    if (parseUnits(toPay, asset.decimals) === parseUnits(asked, asset.decimals)) return undefined;
    return this.failure(
      "AMOUNT_MISMATCH",
      `Landed asked for ${this.clean(toPay, 40)} ${this.clean(asset.symbol, 20)}, not the ${asked} requested. Nothing was sent`,
      extra,
    );
  }

  /**
   * Gets the Landed chain of the wallet's network.
   *
   * @param walletProvider - The wallet provider.
   * @returns The Landed chain id.
   */
  private walletChain(walletProvider: EvmWalletProvider): string {
    const networkId = walletProvider.getNetwork().networkId;
    const chain = networkId ? NETWORK_ID_TO_LANDED_CHAIN[networkId] : undefined;
    if (!chain) throw new Error(`Landed does not support the wallet's network (${networkId})`);
    return chain;
  }

  /**
   * Turns a network the agent named into a Landed chain id.
   *
   * @param network - An AgentKit network id or a Landed chain id.
   * @returns The Landed chain id.
   */
  private landedChainOf(network: string): string {
    return NETWORK_ID_TO_LANDED_CHAIN[network] ?? network.trim().toLowerCase();
  }

  /**
   * Finds the asset Landed knows for a token on a chain.
   *
   * @param token - A symbol, a contract address or a Landed asset key.
   * @param chain - The Landed chain id.
   * @returns The asset.
   */
  private async resolveAsset(token: string, chain: string): Promise<LandedAsset> {
    const assets = await this.assets();
    const onChain = assets.filter(a => a.chain === chain);
    if (!onChain.length) {
      const chains = [...new Set(assets.map(a => a.chain))].sort().join(", ");
      throw new Error(`Landed does not support the network '${chain}'. Supported: ${chains}`);
    }

    const wanted = token.trim();
    const lower = wanted.toLowerCase();
    const match =
      onChain.find(a => a.key === wanted) ??
      (lower === NATIVE_TOKEN_ALIAS ? onChain.find(a => a.contract === null) : undefined) ??
      onChain.find(a => a.contract?.toLowerCase() === lower) ??
      onChain.find(a => a.symbol === wanted) ??
      onChain.find(a => a.symbol.toLowerCase() === lower);
    if (!match) {
      const symbols = onChain.map(a => this.clean(a.symbol, 20)).join(", ");
      throw new Error(`Landed does not route ${wanted} on '${chain}'. Available there: ${symbols}`);
    }
    return match;
  }

  /**
   * Gets the assets Landed routes, kept for a few minutes.
   *
   * @returns The assets.
   */
  private async assets(): Promise<LandedAsset[]> {
    if (this.#assets && Date.now() - this.#assets.at < LANDED_ASSETS_TTL_MS) {
      return this.#assets.list;
    }
    const list = await this.request<LandedAsset[]>("GET", "/swap/assets");
    this.#assets = { at: Date.now(), list };
    return list;
  }

  /**
   * Calls the Landed API.
   *
   * @param method - The HTTP method.
   * @param path - The path, after the base URL.
   * @param body - The JSON body, if any.
   * @param headers - Extra headers.
   * @returns The response's data.
   */
  private async request<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> {
    const response = await fetch(`${this.#baseUrl}${path}`, {
      method,
      headers: {
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(this.#apiKey ? { "x-api-key": this.#apiKey } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      // A redirect could carry the API key, or the answer, to somewhere else.
      redirect: "error",
      signal: AbortSignal.timeout(LANDED_REQUEST_TIMEOUT_MS),
    });

    const text = await readCapped(response);
    let envelope: LandedEnvelope<T> | undefined;
    try {
      envelope = JSON.parse(text) as LandedEnvelope<T>;
    } catch {
      envelope = undefined;
    }

    if (!response.ok || envelope?.data === undefined) {
      throw new LandedApiError(
        this.clean(envelope?.message ?? `Landed API returned ${response.status}`),
        envelope?.reason,
        response.status,
      );
    }
    return envelope.data;
  }

  /**
   * Picks the fields of a quote an agent needs.
   *
   * @param quote - The quote.
   * @returns The summary.
   */
  private summarizeQuote(quote: LandedQuote) {
    return {
      provider: this.clean(quote.provider),
      amountOut: quote.amountOut,
      minAmountOut: quote.minAmountOut,
      allInCostBps: quote.allInBps,
      originGasUsd: quote.originGasUsd ?? null,
      timeEstimateSec: quote.timeEstimateSec ?? null,
      ...(quote.via
        ? { via: { asset: this.clean(quote.via.asset), provider: this.clean(quote.via.provider) } }
        : {}),
    };
  }

  /**
   * Picks the fields of an order an agent needs.
   *
   * @param order - The order.
   * @returns The summary.
   */
  private summarizeOrder(order: LandedOrder) {
    return {
      orderId: this.clean(order.orderId),
      provider: this.clean(order.provider),
      from: order.from,
      to: order.to,
      amountIn: order.amountInExact ?? order.amountIn,
      expectedAmountOut: order.amountOut,
      minAmountOut: order.minAmountOut,
      depositAddress: order.depositAddress,
      state: this.clean(order.state),
      final: order.final,
      originTxs: order.originTxs,
      destinationTxs: order.destinationTxs,
      deliveredOut: order.deliveredOut,
      refunded: order.refunded,
      deadline: order.deadline,
    };
  }

  /**
   * Lists why providers gave no price.
   *
   * @param result - The quote result.
   * @returns One line per provider.
   */
  private providerErrors(result: LandedQuoteResult) {
    return (result.errors ?? []).map(e => ({
      provider: e.provider,
      error: this.clean(e.message ?? e.reason ?? "no price"),
    }));
  }

  /**
   * Cleans text from outside before it reaches the agent.
   *
   * @param value - The text.
   * @param maxLength - The most characters to keep.
   * @returns The cleaned text.
   */
  private clean(value: string, maxLength = MAX_ERROR_LENGTH): string {
    return sanitizeOnchainMetadata(String(value), maxLength);
  }

  /**
   * Builds a failure.
   *
   * @param reason - A machine-readable reason.
   * @param error - What went wrong.
   * @param extra - More fields.
   * @returns A JSON string.
   */
  private failure(reason: string, error: string, extra: Record<string, unknown> = {}): string {
    return JSON.stringify({ success: false, reason, error, ...extra });
  }

  /**
   * Builds a failure from a thrown error.
   *
   * @param error - What was thrown.
   * @param context - What was being done.
   * @param extra - More fields.
   * @returns A JSON string.
   */
  private failureFrom(
    error: unknown,
    context: string,
    extra: Record<string, unknown> = {},
  ): string {
    const reason = error instanceof LandedApiError ? (error.reason ?? "API_ERROR") : "ERROR";
    const message = error instanceof Error ? error.message : String(error);
    return this.failure(reason, `${context}: ${this.clean(message)}`, extra);
  }
}

export const landedActionProvider = (config: LandedActionProviderConfig = {}) =>
  new LandedActionProvider(config);
