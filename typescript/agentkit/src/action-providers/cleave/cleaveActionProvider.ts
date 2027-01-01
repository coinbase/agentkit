import { z } from "zod";
import { Hex, erc20Abi, parseUnits } from "viem";
import {
  CHAIN_IDS,
  callTool,
  screenGetGas,
  screenPlanSwap,
  type ChainId,
  type CleaveToolsOptions,
  type GetGasInput,
  type PlanSwapInput,
  type ToolEndpoint,
} from "@cleave-protocol/ai-sdk/core";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { EvmWalletProvider } from "../../wallet-providers";
import { sanitizeOnchainMetadata } from "../../utils";
import {
  CleaveBuyGasSchema,
  CleaveExecuteSwapSchema,
  CleaveFindTokenSchema,
  CleavePlanSwapSchema,
  CleaveQuoteGasSchema,
  CleaveTrackSwapSchema,
} from "./schemas";

/**
 * Configuration for the CleaveActionProvider.
 */
export interface CleaveActionProviderConfig {
  /**
   * Optional partner key. No key is needed.
   */
  apiKey?: string;

  /**
   * API origin; it must use https://. Defaults to https://api.cleave.fi.
   */
  baseUrl?: string;

  /**
   * Time limit for each API call in milliseconds. Defaults to 30000.
   */
  timeoutMs?: number;
}

type Body = Record<string, unknown>;

type Leaf = (value: unknown) => unknown;

type Shape = Leaf | [Shape] | Fields;

interface Fields {
  [key: string]: Shape;
}

interface PlannedSwap {
  wallet: string;
  chainId: ChainId;
  request: PlanSwapInput;
  plan: Body;
  shown: Body;
  validUntil: number;
  expiresAt: number;
}

const DELEGATION_PREFIX = "0xef0100";

const SMART_WALLETS = new Set(["cdp_smart_wallet_provider", "zerodev_wallet_provider"]);

const USER_OP_WALLETS = new Set(["cdp_smart_wallet_provider"]);

const GAS_PAY_CHAINS: readonly number[] = [1, 10, 137, 8453, 42161];

const PINNED_SYMBOLS: Record<number, readonly string[]> = {
  1: ["usdc", "eth", "weth"],
  10: ["usdc", "eth", "weth"],
  56: ["usdc", "bnb", "wbnb"],
  137: ["usdc", "pol", "wpol"],
  8453: ["usdc", "eth", "weth"],
  42161: ["usdc", "eth", "weth"],
};

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

const PULL_WORDS: Record<string, readonly number[]> = {
  "0xab33b1ec": [2],
  "0xe0b7822f": [9],
  "0x84022178": [2, 9],
  "0x9edd28ad": [1],
  "0xad5425c6": [4],
  "0x2e1a7d4d": [0],
};

const RECIPIENT_WORD: Record<string, number> = {
  "0x84022178": 14,
  "0xf79eec2e": 14,
  "0x9edd28ad": 4,
  "0xad5425c6": 1,
  "0x609ea081": 2,
};

const USDC_DECIMALS: Record<number, number> = { 1: 6, 10: 6, 56: 18, 137: 6, 8453: 6, 42161: 6 };

const PLAN_ONLY = "This route can't be executed by this provider; plan only";

const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

const MAX_PLANS = 32;

const MAX_RESPONSE_LENGTH = 100_000;

const textUpTo =
  (max: number): Leaf =>
  value =>
    typeof value === "string" ? sanitizeOnchainMetadata(value, max) : undefined;

const matching =
  (pattern: RegExp): Leaf =>
  value =>
    typeof value === "string" && pattern.test(value) ? value : undefined;

const TEXT = textUpTo(1_000);

const NAME = textUpTo(50);

const HEX = matching(/^0x[0-9a-fA-F]*$/);

const ADDR = matching(ADDRESS);

const FLAG: Leaf = value => (typeof value === "boolean" ? value : undefined);

const DECIMAL = matching(/^[0-9]+(?:\.[0-9]+)?$/);

const NUMBER: Leaf = value => (typeof value === "number" ? value : DECIMAL(value));

const NOTICE: Fields = {
  code: TEXT,
  level: TEXT,
  title: TEXT,
  message: TEXT,
  text: TEXT,
  retryAfterSec: NUMBER,
};

const ERROR: Fields = {
  apiVersion: TEXT,
  requestId: TEXT,
  error: {
    code: TEXT,
    reason: TEXT,
    message: TEXT,
    detail: TEXT,
    retryable: FLAG,
    retryAfterSec: NUMBER,
    suggestion: {
      tokenOut: ADDR,
      minAmountIn: NUMBER,
      maxAmountIn: NUMBER,
      maxGasAmountIn: NUMBER,
      minSlippageBps: NUMBER,
      recommendedSlippageBps: NUMBER,
      candidates: [ADDR],
    },
    notices: [NOTICE],
  },
};

const FOUND_TOKEN: Fields = {
  ...ERROR,
  ambiguous: FLAG,
  candidates: [
    { address: ADDR, decimals: NUMBER, listed: FLAG, symbol: NAME, name: NAME, flags: [TEXT] },
  ],
};

const SWAP_STATUS: Fields = {
  ...ERROR,
  status: TEXT,
  matchesPlan: FLAG,
  arrived: { chainId: NUMBER, token: ADDR, symbol: NAME, amount: NUMBER, txHash: HEX },
  planned: { minimum: NUMBER, fallback: ADDR },
  pollAfterSec: NUMBER,
  receipt: { chainId: NUMBER, txHash: HEX, block: NUMBER },
  detail: TEXT,
  note: TEXT,
};

const SWAP_PLAN: Fields = {
  ...ERROR,
  requestId: TEXT,
  blocked: FLAG,
  requiresConfirmation: FLAG,
  route: { class: TEXT, outcomeKind: TEXT, endStates: [TEXT], etaSec: NUMBER },
  send: { chainId: NUMBER, token: ADDR, symbol: NAME, amount: NUMBER },
  pullsAtMost: NUMBER,
  receive: {
    chainId: NUMBER,
    token: ADDR,
    symbol: NAME,
    expected: NUMBER,
    minimum: NUMBER,
    fallback: { token: ADDR, symbol: NAME, when: TEXT, guaranteed: FLAG, minimum: NUMBER },
    refund: { chainId: NUMBER, token: ADDR, when: TEXT, guaranteed: FLAG },
  },
  fees: [{ kind: TEXT, token: ADDR, amount: NUMBER }],
  notices: [NOTICE],
  quotedAt: NUMBER,
  validUntil: NUMBER,
  calls: [{ chainId: NUMBER, from: ADDR, to: ADDR, data: HEX, value: HEX, gas: HEX }],
};

const GAS_ORDER: Fields = {
  chainId: NUMBER,
  token: ADDR,
  shell: ADDR,
  router: ADDR,
  railId: HEX,
  adapter: ADDR,
  dstChainId: NUMBER,
  dstToken: ADDR,
  dstDecimals: NUMBER,
  handler: ADDR,
  dstShell: ADDR,
  dstWrappedNative: ADDR,
  amount: NUMBER,
  fee: NUMBER,
  feeRecipient: ADDR,
  maxProtocolFeeBps: NUMBER,
  relayFee: NUMBER,
  refundTo: ADDR,
  recipient: ADDR,
  outputAmount: NUMBER,
  minOut: NUMBER,
  messageHash: HEX,
  deadline: NUMBER,
  quoteId: HEX,
};

const GAS_OFFER: Fields = {
  ...ERROR,
  kind: TEXT,
  payChainId: NUMBER,
  chainId: NUMBER,
  payTo: ADDR,
  factory: ADDR,
  template: ADDR,
  order: GAS_ORDER,
  hubs: [ADDR],
  orderHash: HEX,
  outcome: TEXT,
  outcomeGuaranteed: FLAG,
  pay: { token: ADDR, symbol: NAME, amount: NUMBER },
  fee: { usdc: NUMBER },
  receive: {
    symbol: NAME,
    minimum: NUMBER,
    minimumWei: NUMBER,
    fallback: { symbol: NAME, when: TEXT, guaranteed: FLAG },
  },
  deadline: NUMBER,
  refundTo: ADDR,
  etaSec: NUMBER,
  notice: TEXT,
};

const GAS_SUBMITTED: Fields = {
  ...ERROR,
  requestId: TEXT,
  state: TEXT,
  payTo: ADDR,
  deadline: NUMBER,
};

const CHECKS = `Every plan is checked before it is returned: every call is from the wallet on its chain; the last call goes to a contract and function on Cleave's published list that fits the route and pays the recipient where its calldata names one; any earlier call only approves the sell token to that contract for exactly what the last call pulls. For USDC and the native or wrapped native coin, the amount sold is also checked against the request.
The checks do not cover the price or the amount received.`;

/**
 * Tells whether a token was given as an address or as a symbol the checks pin on that chain.
 *
 * @param token - The token as given.
 * @param chainId - The chain the token is on.
 * @returns True when the checks bind the token.
 */
function pinned(token: string, chainId: number): boolean {
  const t = token.trim();
  return ADDRESS.test(t) || (PINNED_SYMBOLS[chainId] ?? []).includes(t.toLowerCase());
}

/**
 * Reads a 32-byte word of calldata after the selector.
 *
 * @param data - The calldata.
 * @param k - The word index.
 * @returns The word as 64 hex digits, or null when the calldata is too short.
 */
function word(data: string, k: number): string | null {
  const w = data.slice(10 + 64 * k, 10 + 64 * (k + 1));
  return w.length === 64 ? w.toLowerCase() : null;
}

/**
 * Removes control and format characters, URLs and the given secrets from a string.
 *
 * @param value - The string to clean.
 * @param secrets - Strings to redact, matched in any case and, for hex, also without 0x.
 * @returns The cleaned string.
 */
function cleanText(value: string, secrets: readonly string[]): string {
  let text = sanitizeOnchainMetadata(value, Infinity).replace(/(?:https?|wss?):\/\/\S+/gi, "[url]");
  for (const secret of secrets) {
    const forms = /^0x[0-9a-fA-F]{32,}$/.test(secret) ? [secret, secret.slice(2)] : [secret];
    for (const form of forms.filter(f => f.length > 0)) {
      text = text.replace(
        new RegExp(form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"),
        "[redacted]",
      );
    }
  }
  return text;
}

/**
 * Removes control and format characters, URLs and the given secrets from every string in a value.
 *
 * @param value - The value to clean.
 * @param secrets - Strings to redact.
 * @returns The cleaned value.
 */
function clean(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "string") return cleanText(value, secrets);
  if (Array.isArray(value)) return value.map(v => clean(v, secrets));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v, secrets)]));
  }
  return value;
}

/**
 * Serializes a response for the model, without URLs or secrets.
 *
 * @param value - The response.
 * @param secrets - Strings to redact.
 * @returns The JSON string.
 */
function respond(value: unknown, secrets: readonly string[] = []): string {
  return JSON.stringify(clean(value, secrets));
}

/**
 * Keeps only the fields a shape lists, each of its type.
 *
 * @param value - The value to filter.
 * @param shape - The fields to keep, or the type of a single value.
 * @param secrets - Strings to redact from every kept string.
 * @returns The filtered value, or undefined when it does not fit the shape.
 */
function allow(value: unknown, shape: Shape, secrets: readonly string[] = []): unknown {
  if (value === null) return null;
  if (typeof shape === "function") {
    return shape(typeof value === "string" ? cleanText(value, secrets) : value);
  }
  if (Array.isArray(shape)) {
    if (!Array.isArray(value)) return undefined;
    return value.map(v => allow(v, shape[0], secrets)).filter(v => v !== undefined);
  }
  if (typeof value !== "object" || Array.isArray(value)) return undefined;
  const kept: Body = {};
  for (const [key, inner] of Object.entries(shape)) {
    const v = allow((value as Body)[key], inner, secrets);
    if (v !== undefined) kept[key] = v;
  }
  return kept;
}

/**
 * Keeps only the listed fields of an API answer, or of its refusal, without the given secrets.
 *
 * @param body - The API answer.
 * @param fields - The fields to keep.
 * @param secrets - Strings to redact.
 * @returns The filtered answer, or a refusal when it is malformed or too large to pass on.
 */
function fromApi(body: Body, fields: Fields, secrets: readonly string[] = []): Body {
  const failed = body.error !== undefined;
  const kept = allow(body, failed ? ERROR : fields, secrets) as Body;
  if (failed && kept.error == null) {
    return {
      error: {
        code: "invalid_response",
        message: "The Cleave API answer is malformed",
        retryable: false,
      },
    };
  }
  if (JSON.stringify(kept).length <= MAX_RESPONSE_LENGTH) return kept;
  return {
    error: {
      code: "response_too_large",
      message: "The Cleave API answer is too large to pass on",
      retryable: false,
    },
  };
}

/**
 * Returns a refusal in the shape the Cleave API uses.
 *
 * @param code - The refusal code.
 * @param message - What went wrong.
 * @param extra - Extra fields to add to the error.
 * @returns The refusal as a JSON string.
 */
function refusal(code: string, message: string, extra: Body = {}): string {
  return respond({ error: { code, message, retryable: false, ...extra } });
}

/**
 * Turns an error into short text for the model.
 *
 * @param error - The error.
 * @returns The text.
 */
function errorText(error: unknown): string {
  const e = error as { shortMessage?: unknown; message?: unknown } | null;
  const text =
    typeof e?.shortMessage === "string"
      ? e.shortMessage
      : typeof e?.message === "string"
        ? e.message
        : String(error);
  return (clean(text, []) as string).slice(0, 300);
}

/**
 * Tells whether a base URL is an https URL with a host and without credentials or whitespace.
 *
 * @param baseUrl - The base URL.
 * @returns True when the URL may be called.
 */
function isHttpsOrigin(baseUrl: string): boolean {
  if (/\s/.test(baseUrl)) return false;
  try {
    const url = new URL(baseUrl);
    return (
      url.protocol === "https:" && url.host !== "" && url.username === "" && url.password === ""
    );
  } catch {
    return false;
  }
}

/**
 * Reads the wallet's chain id when Cleave supports it.
 *
 * @param walletProvider - The wallet provider.
 * @returns The chain id, or null when Cleave does not support the chain.
 */
function walletChain(walletProvider: EvmWalletProvider): ChainId | null {
  const id = Number(walletProvider.getNetwork().chainId);
  return (CHAIN_IDS as readonly number[]).includes(id) ? (id as ChainId) : null;
}

/**
 * Tells whether the wallet still has the address and chain a plan or offer was made for.
 *
 * @param walletProvider - The wallet provider.
 * @param wallet - The address the plan or offer was made for.
 * @param chainId - The chain the plan or offer was made for.
 * @returns True when both are unchanged.
 */
function sameWallet(walletProvider: EvmWalletProvider, wallet: string, chainId: number): boolean {
  return (
    walletProvider.getAddress().toLowerCase() === wallet.toLowerCase() &&
    Number(walletProvider.getNetwork().chainId) === chainId
  );
}

/**
 * Builds the typed data the wallet signs, with uint fields as bigints.
 *
 * @param typedData - The typed data from a screened gas offer.
 * @returns The typed data ready for signTypedData.
 */
function signable(typedData: Body): Body {
  const types = typedData.types as Record<string, { name: string; type: string }[]>;
  const primaryType = typedData.primaryType as string;
  const message = { ...(typedData.message as Body) };
  for (const field of types[primaryType] ?? []) {
    if (/^u?int[0-9]*$/.test(field.type) && typeof message[field.name] === "string") {
      message[field.name] = BigInt(message[field.name] as string);
    }
  }
  return { ...typedData, message };
}

const screenGas = (request: GetGasInput, body: Body): Body =>
  body.error === undefined ? screenGetGas(request, body) : body;

/**
 * CleaveActionProvider plans and executes swaps, cross-chain swaps and gas top-ups with Cleave.
 */
export class CleaveActionProvider extends ActionProvider<EvmWalletProvider> {
  readonly #options: CleaveToolsOptions;
  readonly #plans = new Map<string, PlannedSwap>();

  /**
   * Constructor for the CleaveActionProvider.
   *
   * @param config - Optional configuration for the provider.
   */
  constructor(config: CleaveActionProviderConfig = {}) {
    super("cleave", []);
    if (config.baseUrl !== undefined && !isHttpsOrigin(config.baseUrl)) {
      throw new Error("CleaveActionProvider baseUrl must use https://");
    }
    const apiKey = config.apiKey ?? process.env.CLEAVE_API_KEY;
    this.#options = {
      ...(config.baseUrl !== undefined && { baseUrl: config.baseUrl }),
      ...(apiKey !== undefined && apiKey !== "" && { apiKey }),
      ...(config.timeoutMs !== undefined && { timeoutMs: config.timeoutMs }),
    };
  }

  /**
   * Finds a token by symbol or address.
   *
   * @param walletProvider - The wallet provider, used for the default chain.
   * @param args - The input arguments for the action.
   * @returns The token, or the candidates, as a JSON string.
   */
  @CreateAction({
    name: "find_token",
    description: `
This tool finds a token with Cleave by symbol or contract address on Ethereum, Arbitrum, Base, BNB Chain, Polygon or Optimism.

It takes the following inputs:
- query: A token symbol or contract address
- chainId: (Optional) The chain to search on; defaults to the wallet's chain

It returns the token's address, decimals and whether it is on Cleave's token list, with a flag when it resembles a listed token.
A symbol shared by several listed tokens returns up to ten candidates by address instead of picking one.
An unlisted token is found only by its address and comes back flagged, without a name or symbol.
Use it before plan_swap when the user names a token by symbol: execute_swap only runs plans whose tokens were given as addresses, or as USDC or the chain's native or wrapped native coin.
`,
    schema: CleaveFindTokenSchema,
  })
  async findToken(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof CleaveFindTokenSchema>,
  ): Promise<string> {
    const chainId = args.chainId ?? walletChain(walletProvider);
    if (chainId === null) return this.#unsupported();
    return this.#call("find_token", { chainId, query: args.query }, FOUND_TOKEN);
  }

  /**
   * Plans a swap from the wallet without sending anything, and keeps the plan for execute_swap.
   *
   * @param walletProvider - The wallet provider whose address and chain the plan is for.
   * @param args - The input arguments for the action.
   * @returns The checked plan as a JSON string.
   */
  @CreateAction({
    name: "plan_swap",
    description: `
This tool plans a token swap with Cleave from the wallet on its current chain: a swap on the same chain, a swap to another of Ethereum, Arbitrum, Base, BNB Chain, Polygon and Optimism, or a swap to the native coin for gas.
It sends nothing and moves no funds.

It takes the following inputs:
- sellToken: The token to sell, a listed symbol or a contract address
- buyToken: The token to receive, a listed symbol or a contract address; it must be on Cleave's token list
- amount: The amount of sellToken in whole units, such as "25.5"
- toChainId: (Optional) The chain of the token to receive; defaults to the wallet's chain
- recipient: (Optional) Who receives; defaults to the wallet. A smart contract wallet must give it for a swap to another chain
- maxSlippageBps: (Optional) The slippage limit in basis points; defaults to 50

The answer leads with blocking notices and warnings, then gives the requestId, the route, what is sent and received, every third-party cost except network gas, the expected time, validUntil and the calls in signing order.
Cleave's fee is included in the price.
${CHECKS}

Important notes:
- execute_swap sends exactly this plan, once, by its requestId, before validUntil (about a minute), from the same wallet on the same chain; after that, plan again
- execute_swap only runs plans whose sellToken and buyToken were given as addresses, or as USDC or the chain's native or wrapped native coin
- execute_swap does not run a swap to another chain that swaps on arrival, or a plan that takes more than the requested amount; those can be planned only
- Before execute_swap, show the user the warnings, the recipient, the amounts, the costs and the slippage, and get their confirmation
- Do not raise slippage above the default 50 bps without the user's consent
`,
    schema: CleavePlanSwapSchema,
  })
  async planSwap(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof CleavePlanSwapSchema>,
  ): Promise<string> {
    const fromChainId = walletChain(walletProvider);
    if (fromChainId === null) return this.#unsupported();
    const request = this.#planRequest(walletProvider, fromChainId, args);
    const needsRecipient = await this.#needsRecipient(walletProvider, request);
    if (needsRecipient !== null) return needsRecipient;
    let plan: Body;
    try {
      const body = await callTool("plan_swap", request, this.#options);
      plan = body.error === undefined ? screenPlanSwap(request, body) : body;
    } catch (error) {
      return this.#unreachable(error);
    }
    const shown = fromApi(plan, SWAP_PLAN);
    if (
      shown.error === undefined &&
      shown.requestId === plan.requestId &&
      plan.blocked === false &&
      Array.isArray(plan.calls) &&
      plan.calls.length > 0 &&
      typeof plan.requestId === "string" &&
      typeof plan.validUntil === "number"
    ) {
      this.#keep({
        wallet: request.wallet,
        chainId: fromChainId,
        request,
        plan,
        shown,
        validUntil: plan.validUntil,
        expiresAt:
          Date.now() / 1000 +
          (typeof plan.quotedAt === "number" ? plan.validUntil - plan.quotedAt : 0),
      });
      return respond({
        ...shown,
        next: "After the user confirms, call execute_swap with this requestId and confirmed: true before validUntil.",
      });
    }
    return respond(shown);
  }

  /**
   * Sends the calls of a plan that plan_swap returned, once.
   *
   * @param walletProvider - The wallet provider that signs and sends the calls.
   * @param args - The input arguments for the action.
   * @returns The sent hashes and the requestId as a JSON string.
   */
  @CreateAction({
    name: "execute_swap",
    description: `
This tool executes a swap that plan_swap returned, from the same wallet on the same chain.

It takes the following inputs:
- requestId: The requestId of the plan_swap answer the user confirmed
- confirmed: Must be true

It sends exactly the calls of that plan, in order, through the wallet, and waits for each one, stopping at the first that fails.
It runs a plan only once and only before its validUntil; otherwise it refuses, and the swap must be planned again.
It also refuses when the plan's sellToken or buyToken was a symbol other than USDC or the chain's native or wrapped native coin, and when the plan does not take exactly the requested amount of an ERC-20 sell token (decimals read from the chain for a token given by address).
A swap to another chain runs only when its transfer pays the recipient directly; a route that swaps on arrival is plan only, and so is a route that takes more than the requested amount.
Before every call it checks that the wallet still has the address and chain the plan was made for.
It returns the hashes and the requestId; then use track_swap with chainId, txHash and requestId to follow the swap.

Important notes:
- Call it only after the user has seen the plan_swap answer and confirmed it, and only then set confirmed to true
- If it returns outcome_unknown, a call may have been sent: follow the instruction it gives before any retry
- Never execute a swap again while one may still be in flight, since sending again can pay twice
`,
    schema: CleaveExecuteSwapSchema,
  })
  async executeSwap(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof CleaveExecuteSwapSchema>,
  ): Promise<string> {
    if (args.confirmed !== true) {
      return refusal("not_confirmed", "execute_swap needs confirmed: true after the user confirms");
    }
    const kept = this.#plans.get(args.requestId);
    this.#plans.delete(args.requestId);
    if (kept === undefined) {
      return refusal(
        "plan_unavailable",
        "No plan with this requestId is waiting to be executed; plan again with plan_swap",
      );
    }
    if (!sameWallet(walletProvider, kept.wallet, kept.chainId)) {
      return refusal(
        "wallet_changed",
        "The wallet's address or chain is not the one the plan was made for; plan again with plan_swap",
      );
    }
    const { request, plan, shown, chainId } = kept;
    const toChainId = request.toChainId ?? chainId;
    if (!pinned(request.sellToken, chainId) || !pinned(request.buyToken, toChainId)) {
      return refusal(
        "token_not_pinned",
        "execute_swap needs sellToken and buyToken as contract addresses, or as USDC or the chain's native or wrapped native coin; use find_token and plan again",
      );
    }
    const calls = plan.calls as Body[];
    const main = String(calls[calls.length - 1]?.data ?? "");
    if (toChainId !== chainId) {
      const k = RECIPIENT_WORD[main.slice(0, 10)];
      const w = k === undefined ? null : word(main, k);
      const recipient = (request.recipient ?? request.wallet).toLowerCase();
      if (w === null || w !== `${"0".repeat(24)}${recipient.slice(2)}`) {
        return refusal("plan_only", `${PLAN_ONLY}: it does not deliver to the recipient directly`);
      }
    }
    const amountCheck = await this.#checkPull(walletProvider, request, plan, main);
    if (amountCheck !== null) return amountCheck;

    const smart = USER_OP_WALLETS.has(walletProvider.getName());
    const label = smart ? "userOpHash" : "txHash";
    const sent: Body[] = [];
    const base = { chainId, requestId: plan.requestId, sent };
    const unknown = (error: unknown) =>
      refusal(
        "outcome_unknown",
        smart
          ? `A call may have been sent and may still be included (${errorText(error)}). Check the wallet's user operation before any retry; do not execute this swap again until then`
          : `A call may have been sent and may still be mined (${errorText(error)}). Track it with track_swap before any retry; do not execute this swap again until then`,
        base,
      );
    for (const [index, call] of calls.entries()) {
      if (Date.now() / 1000 >= Math.min(kept.validUntil, kept.expiresAt)) {
        return refusal(
          "plan_expired",
          sent.length === 0
            ? "The plan has expired; plan again with plan_swap"
            : "The plan expired before all calls were sent",
          base,
        );
      }
      if (!sameWallet(walletProvider, kept.wallet, chainId)) {
        return refusal(
          "wallet_changed",
          "The wallet's address or chain changed; the calls after this point were not sent",
          base,
        );
      }
      let hash: Hex;
      try {
        hash = await walletProvider.sendTransaction({
          to: call.to as Hex,
          data: call.data as Hex,
          value: BigInt(call.value as string),
          ...(!smart && typeof call.gas === "string" ? { gas: BigInt(call.gas) } : {}),
        });
      } catch (error) {
        return unknown(error);
      }
      const entry: Body = { [label]: hash, status: "pending" };
      sent.push(entry);
      let receipt: { status?: unknown; transactionHash?: unknown } | undefined;
      try {
        receipt = await walletProvider.waitForTransactionReceipt(hash);
      } catch (error) {
        if (!smart) return unknown(error);
        try {
          receipt = await walletProvider.waitForTransactionReceipt(hash);
        } catch (again) {
          return unknown(again);
        }
      }
      entry.status = String(receipt?.status);
      if (smart && typeof receipt?.transactionHash === "string") {
        entry.txHash = receipt.transactionHash;
      }
      if (entry.status !== "success" && entry.status !== "complete") {
        return refusal(
          "transaction_failed",
          index > 0 && index === calls.length - 1
            ? "A call failed; the calls after it were not sent. The approve before it stays mined: the Cleave contract keeps an allowance for exactly the planned amount"
            : "A call failed; the calls after it were not sent",
          base,
        );
      }
    }
    const txHash = sent[sent.length - 1]?.txHash;
    return respond({
      requestId: plan.requestId,
      chainId,
      txHash,
      sent,
      route: shown.route,
      send: shown.send,
      receive: shown.receive,
      fees: shown.fees,
      notices: shown.notices,
      next:
        typeof txHash === "string"
          ? "Call track_swap with chainId, txHash and requestId to follow the swap."
          : "The wallet did not report the mined transaction hash; check the wallet's user operation.",
    });
  }

  /**
   * Reports the status of a sent swap or gas order.
   *
   * @param _walletProvider - The wallet provider (unused).
   * @param args - The input arguments for the action.
   * @returns The status as a JSON string.
   */
  @CreateAction({
    name: "track_swap",
    description: `
This tool reports the status of a swap sent with execute_swap or a gas order placed with buy_gas.

It takes the following inputs:
- chainId and txHash: The chain and transaction hash of the sent swap
- requestId: The requestId from execute_swap, or for a gas order the requestId alone

It returns the state (for example pending, in flight, delivered, refund pending or refunded), what arrived against the plan and on which chain, and when to check again.
It takes transaction hashes, not user operation hashes.
A transaction to a contract outside Cleave's published list is reported as such.
Use it when the user asks whether a swap arrived, and before any new attempt, since sending a plan that is still in flight again can pay twice.
`,
    schema: CleaveTrackSwapSchema,
  })
  async trackSwap(
    _walletProvider: EvmWalletProvider,
    args: z.infer<typeof CleaveTrackSwapSchema>,
  ): Promise<string> {
    const input: Body = {};
    if (args.chainId != null) input.chainId = args.chainId;
    if (args.txHash != null) input.txHash = args.txHash;
    if (args.requestId != null) input.requestId = args.requestId;
    return this.#call("track_swap", input, SWAP_STATUS);
  }

  /**
   * Quotes a gas top-up paid in USDC from the wallet, without signing.
   *
   * @param walletProvider - The wallet provider that would pay.
   * @param args - The input arguments for the action.
   * @returns The checked offer as a JSON string.
   */
  @CreateAction({
    name: "quote_gas",
    description: `
This tool quotes native gas (ETH, BNB or POL) from Cleave, paid in USDC from the wallet on its current chain, which must be Ethereum, Arbitrum, Base, Optimism or Polygon.
It signs nothing and moves no funds.

It takes the following inputs:
- amount: The USDC to pay, such as "5"
- toChainId: (Optional) The chain the native coin is delivered on; defaults to the wallet's chain
- recipient: (Optional) Who receives the native coin; defaults to the wallet
- refundTo: (Optional) Where a refund goes on the wallet's chain; defaults to the wallet

It returns the fee, the minimum native amount, the deadline and the order.
Before it is returned, the offer is checked: the authorization is a USDC ReceiveWithAuthorization from the wallet; the order carries the requested amount and recipient, Cleave's pinned contracts and the fee and minimum the offer shows; the order hash and the payment address are recomputed.
An offer needs 2 to 50 USDC (at least 5 USDC for gas on Ethereum) that covers the fee, and a recipient that accepts the native coin; otherwise, or while the route is paused, no offer is returned and the answer says why.
Before buy_gas, show the user the payer, the recipient, the amount and the fee, and get their confirmation.
When the wallet already holds some gas, plan_swap can plan a swap to the native coin instead.
`,
    schema: CleaveQuoteGasSchema,
  })
  async quoteGas(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof CleaveQuoteGasSchema>,
  ): Promise<string> {
    const payChainId = walletChain(walletProvider);
    if (payChainId === null) return this.#unsupported();
    if (!GAS_PAY_CHAINS.includes(payChainId)) return this.#noGasPay();
    const request = this.#gasRequest(walletProvider, payChainId, args);
    try {
      const offer = screenGas(request, await callTool("get_gas", request, this.#options));
      return respond(fromApi(offer, GAS_OFFER));
    } catch (error) {
      return this.#unreachable(error);
    }
  }

  /**
   * Buys a gas top-up: signs a fresh offer's USDC authorization and submits it.
   *
   * @param walletProvider - The wallet provider that signs the authorization.
   * @param args - The input arguments for the action.
   * @returns The requestId to track as a JSON string.
   */
  @CreateAction({
    name: "buy_gas",
    description: `
This tool buys native gas with USDC through Cleave from the wallet on its current chain.
It takes the same inputs as quote_gas, plus confirmed, which must be true.

It gets a fresh offer for the same inputs and runs the same checks as quote_gas.
It then signs the offer's single USDC authorization with the wallet, which costs no gas, and passes the signed order to Cleave's relayer.
It returns a requestId for track_swap.

Important notes:
- Call it only after the user has seen the quote_gas answer and confirmed it, and only then set confirmed to true
- The wallet must sign with its own key; smart wallet providers and smart contract wallets are refused
- An authorization not used by its deadline expires and takes nothing
- If the submission fails or times out, the order may still have been accepted: track the trackRequestId it returns before buying again
`,
    schema: CleaveBuyGasSchema,
  })
  async buyGas(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof CleaveBuyGasSchema>,
  ): Promise<string> {
    if (args.confirmed !== true) {
      return refusal("not_confirmed", "buy_gas needs confirmed: true after the user confirms");
    }
    const payChainId = walletChain(walletProvider);
    if (payChainId === null) return this.#unsupported();
    if (!GAS_PAY_CHAINS.includes(payChainId)) return this.#noGasPay();
    if (SMART_WALLETS.has(walletProvider.getName())) return this.#ownKeyOnly();
    const request = this.#gasRequest(walletProvider, payChainId, args);
    let offer: Body;
    try {
      offer = screenGas(request, await callTool("get_gas", request, this.#options));
    } catch (error) {
      return this.#unreachable(error);
    }
    if (offer.error !== undefined) return respond(fromApi(offer, GAS_OFFER));
    if (
      typeof offer.offer !== "string" ||
      typeof offer.typedData !== "object" ||
      offer.typedData === null
    ) {
      return refusal("no_offer", "The answer carries no offer to sign");
    }
    const validBefore = Number((offer.typedData as { message?: Body }).message?.validBefore);
    const deadline = typeof offer.deadline === "number" ? offer.deadline : 0;
    if (!(Date.now() / 1000 < Math.min(validBefore, deadline))) {
      return refusal("offer_expired", "The offer expired before signing; quote again");
    }
    try {
      const code = await walletProvider
        .getPublicClient()
        .getCode({ address: request.wallet as Hex });
      if (
        code !== undefined &&
        code !== "0x" &&
        !(code.startsWith(DELEGATION_PREFIX) && code.length === 48)
      ) {
        return this.#ownKeyOnly();
      }
    } catch (error) {
      return refusal(
        "wallet_not_supported",
        `The wallet's code could not be read: ${errorText(error)}`,
      );
    }
    if (!sameWallet(walletProvider, request.wallet as string, payChainId)) {
      return refusal(
        "wallet_changed",
        "The wallet's address or chain changed before signing; nothing was signed",
      );
    }
    const trackRequestId = `g:${payChainId}:${offer.orderHash}`;
    let signature: string;
    try {
      signature = await walletProvider.signTypedData(signable(offer.typedData as Body));
    } catch (error) {
      return refusal("signing_failed", `The wallet did not sign: ${errorText(error)}`);
    }
    const secrets = [signature];
    const submit: GetGasInput = { offer: offer.offer, signature, wallet: request.wallet };
    try {
      const order = fromApi(
        screenGas(submit, await callTool("get_gas", submit, this.#options)),
        GAS_SUBMITTED,
        secrets,
      );
      if (order.error !== undefined) return respond({ ...order, trackRequestId }, secrets);
      return respond(
        { ...order, trackRequestId, next: "Call track_swap with requestId to follow the order." },
        secrets,
      );
    } catch (error) {
      return respond(
        {
          error: {
            code: "submission_unknown",
            message: `The order may have been accepted: ${errorText(error)}`,
            retryable: false,
            trackRequestId,
          },
        },
        secrets,
      );
    }
  }

  /**
   * Checks if the provider supports the network.
   *
   * @param network - The network to check.
   * @returns True for Ethereum, Optimism, BNB Chain, Polygon, Base and Arbitrum.
   */
  supportsNetwork = (network: Network): boolean =>
    network.protocolFamily === "evm" &&
    (CHAIN_IDS as readonly number[]).includes(Number(network.chainId));

  /**
   * Keeps a plan for execute_swap, dropping expired and old ones.
   *
   * @param planned - The plan and what it was made for.
   */
  #keep(planned: PlannedSwap): void {
    const now = Date.now() / 1000;
    for (const [id, p] of this.#plans) if (p.validUntil <= now) this.#plans.delete(id);
    while (this.#plans.size >= MAX_PLANS) {
      const oldest = this.#plans.keys().next().value as string;
      this.#plans.delete(oldest);
    }
    this.#plans.set(planned.plan.requestId as string, planned);
  }

  /**
   * Checks that the main call pulls exactly the requested amount of an ERC-20 sell token.
   *
   * @param walletProvider - The wallet provider, used to read the token's decimals.
   * @param request - The plan_swap request.
   * @param plan - The checked plan.
   * @param main - The main call's calldata.
   * @returns The refusal as a JSON string, or null when the plan may be sent.
   */
  async #checkPull(
    walletProvider: EvmWalletProvider,
    request: PlanSwapInput,
    plan: Body,
    main: string,
  ): Promise<string | null> {
    const token = String((plan.send as Body | undefined)?.token ?? "").toLowerCase();
    if (token === NATIVE) return null;
    const words = PULL_WORDS[main.slice(0, 10)];
    if (words === undefined) {
      return refusal("plan_only", `${PLAN_ONLY}: the amount it takes cannot be checked`);
    }
    const symbol = request.sellToken.trim().toLowerCase();
    let decimals: number;
    if (symbol === "usdc") {
      decimals = USDC_DECIMALS[request.fromChainId] ?? -1;
    } else if (!ADDRESS.test(symbol)) {
      decimals = 18;
    } else {
      try {
        decimals = Number(
          await walletProvider.readContract({
            address: token as Hex,
            abi: erc20Abi,
            functionName: "decimals",
          }),
        );
      } catch (error) {
        return refusal(
          "amount_unchecked",
          `The sell token's decimals could not be read: ${errorText(error)}`,
        );
      }
    }
    const fraction = request.amount.split(".")[1] ?? "";
    if (
      !Number.isInteger(decimals) ||
      decimals < 0 ||
      decimals > 77 ||
      fraction.length > decimals
    ) {
      return refusal(
        "amount_mismatch",
        "The requested amount does not fit the sell token's decimals",
      );
    }
    const wanted = parseUnits(request.amount, decimals);
    for (const k of words) {
      const w = word(main, k);
      if (w === null || BigInt(`0x${w}`) !== wanted) {
        return refusal(
          "amount_mismatch",
          "The plan does not take exactly the requested amount of the sell token; it can be planned but not executed here",
        );
      }
    }
    return null;
  }

  /**
   * Builds a plan_swap request for the wallet.
   *
   * @param walletProvider - The wallet provider.
   * @param fromChainId - The wallet's chain id.
   * @param args - The swap inputs.
   * @returns The plan_swap request.
   */
  #planRequest(
    walletProvider: EvmWalletProvider,
    fromChainId: ChainId,
    args: z.infer<typeof CleavePlanSwapSchema>,
  ): PlanSwapInput {
    const request: PlanSwapInput = {
      fromChainId,
      sellToken: args.sellToken,
      buyToken: args.buyToken,
      amount: args.amount,
      wallet: walletProvider.getAddress(),
    };
    if (args.toChainId != null) request.toChainId = args.toChainId;
    if (args.recipient != null) request.recipient = args.recipient;
    if (args.maxSlippageBps != null) request.maxSlippageBps = args.maxSlippageBps;
    return request;
  }

  /**
   * Builds a get_gas offer request for the wallet.
   *
   * @param walletProvider - The wallet provider.
   * @param payChainId - The wallet's chain id.
   * @param args - The gas inputs.
   * @returns The get_gas request.
   */
  #gasRequest(
    walletProvider: EvmWalletProvider,
    payChainId: ChainId,
    args: z.infer<typeof CleaveQuoteGasSchema>,
  ): GetGasInput {
    const wallet = walletProvider.getAddress();
    const request: GetGasInput = {
      payChainId,
      chainId: args.toChainId ?? payChainId,
      recipient: args.recipient ?? wallet,
      amount: args.amount,
      wallet,
    };
    if (args.refundTo != null) request.refundTo = args.refundTo;
    return request;
  }

  /**
   * Calls a read-only endpoint.
   *
   * @param endpoint - The endpoint.
   * @param input - The request body.
   * @param fields - The answer fields to keep.
   * @returns The answer as a JSON string.
   */
  async #call(endpoint: ToolEndpoint, input: Body, fields: Fields): Promise<string> {
    try {
      return respond(fromApi(await callTool(endpoint, input, this.#options), fields));
    } catch (error) {
      return this.#unreachable(error);
    }
  }

  /**
   * Refuses a cross-chain swap from a smart contract wallet that names no recipient.
   *
   * @param walletProvider - The wallet provider.
   * @param request - The plan_swap request.
   * @returns The refusal as a JSON string, or null when the swap may go ahead.
   */
  async #needsRecipient(
    walletProvider: EvmWalletProvider,
    request: PlanSwapInput,
  ): Promise<string | null> {
    if (request.toChainId === undefined || request.toChainId === request.fromChainId) return null;
    if (request.recipient !== undefined) return null;
    let smart = SMART_WALLETS.has(walletProvider.getName());
    if (!smart) {
      try {
        const code = await walletProvider
          .getPublicClient()
          .getCode({ address: request.wallet as Hex });
        smart =
          code !== undefined &&
          code !== "0x" &&
          !(code.startsWith(DELEGATION_PREFIX) && code.length === 48);
      } catch {
        smart = true;
      }
    }
    if (!smart) return null;
    return refusal(
      "recipient_required",
      "This wallet is a smart contract wallet, which may not exist at the same address on the other chain; pass the recipient on that chain",
    );
  }

  /**
   * Refuses a wallet that does not sign with its own key.
   *
   * @returns The refusal as a JSON string.
   */
  #ownKeyOnly(): string {
    return refusal("wallet_not_supported", "buy_gas needs a wallet that signs with its own key");
  }

  /**
   * Describes a wallet chain that gas top-ups are not paid from.
   *
   * @returns The refusal as a JSON string.
   */
  #noGasPay(): string {
    return refusal(
      "unsupported_chain",
      "Gas top-ups are not offered for this chain; they are paid from Ethereum, Optimism, Polygon, Base or Arbitrum",
    );
  }

  /**
   * Describes an unsupported wallet chain.
   *
   * @returns The refusal as a JSON string.
   */
  #unsupported(): string {
    return refusal(
      "unsupported_chain",
      "Cleave supports Ethereum, Optimism, BNB Chain, Polygon, Base and Arbitrum",
    );
  }

  /**
   * Describes an API call that did not complete.
   *
   * @param error - The error thrown.
   * @returns The refusal as a JSON string.
   */
  #unreachable(error: unknown): string {
    return respond({
      error: { code: "unreachable", message: errorText(error), retryable: true },
    });
  }
}

export const cleaveActionProvider = (config?: CleaveActionProviderConfig) =>
  new CleaveActionProvider(config);
