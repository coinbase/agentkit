import { wrapFetchWithPaymentFromConfig, type PaymentPolicy } from "@x402/fetch";
import { ExactEvmScheme, type ClientEvmSigner } from "@x402/evm";
import { sanitizeOnchainMetadata } from "../../utils";
import type { TokenVerdictArgs } from "./schemas";
import {
  BASE_NETWORK,
  BASE_USDC_ADDRESS,
  TOKEN_VERDICT_BASE_URL,
  TOKEN_VERDICT_PATH,
  TOKEN_VERDICT_PAY_TO,
  TOKEN_VERDICT_PRICE,
  USDC_DECIMALS,
} from "./constants";

export interface TokenVerdictOptions {
  /** Service base URL override (default: production). Must use https://. */
  baseUrl?: string;
  /**
   * Spend guard: the maximum amount authorized for a single call.
   * Defaults to the known price ($0.02) so a hostile or repriced
   * endpoint can never silently charge more.
   */
  maxAmountPerPayment?: string;
  /**
   * Spend guard: the only recipient a payment may go to. Defaults to
   * the service's production payTo; a challenge naming any other
   * recipient is refused before anything is signed.
   */
  payTo?: string;
  /** fetch implementation override (used by tests). */
  fetchImpl?: typeof fetch;
}

/** Per-call HTTP timeout for the (paying) request. */
const REQUEST_TIMEOUT_MS = 30_000;

/** Hard cap on the upstream response body we will parse and return. */
const MAX_RESPONSE_CHARS = 32_768;

/**
 * Converts a dollar amount ("$0.02") to atomic USDC units.
 *
 * Amounts with more fractional precision than USDC supports (more
 * than 6 decimal places) are rejected rather than silently truncated.
 *
 * @param amount - The dollar amount to convert
 * @returns The amount in atomic USDC units
 */
function usdToAtomic(amount: string): bigint {
  const match = /^\$?(\d+)(?:\.(\d+))?$/.exec(amount.trim());
  if (!match) {
    throw new Error(`Invalid dollar amount: ${amount}`);
  }
  const fraction = match[2] ?? "";
  if (fraction.length > USDC_DECIMALS) {
    throw new Error(
      `Invalid dollar amount: ${amount} has more than ${USDC_DECIMALS} decimal places`,
    );
  }
  const whole = BigInt(match[1]);
  const padded = fraction.padEnd(USDC_DECIMALS, "0");
  return whole * 10n ** BigInt(USDC_DECIMALS) + BigInt(padded || "0");
}

/**
 * Builds the spend-guard policy for the x402 client: only payment
 * requirements payable in USDC on Base, to the service's expected
 * payTo, at or under the per-call cap are offered to the signer.
 * Anything else is filtered out before payment creation, so the
 * client refuses to pay instead of signing.
 *
 * @param maxAmountPerPayment - The maximum amount authorized per call (e.g. "$0.02")
 * @param expectedPayTo - The only recipient a payment may go to
 * @returns A payment policy enforcing the cap and the pinned payTo
 */
export function maxAmountPolicy(
  maxAmountPerPayment: string,
  expectedPayTo: string = TOKEN_VERDICT_PAY_TO,
): PaymentPolicy {
  const maxAmount = usdToAtomic(maxAmountPerPayment);
  return (_x402Version, paymentRequirements) =>
    paymentRequirements.filter(
      requirement =>
        requirement.network === BASE_NETWORK &&
        requirement.asset.toLowerCase() === BASE_USDC_ADDRESS.toLowerCase() &&
        requirement.payTo.toLowerCase() === expectedPayTo.toLowerCase() &&
        BigInt(requirement.amount) <= maxAmount,
    );
}

/**
 * Build a fetch that pays Token Verdict's x402 challenges automatically.
 *
 * This is the standard x402 v2 client flow — `@x402/fetch`'s
 * `wrapFetchWithPaymentFromConfig` + `@x402/evm`'s `ExactEvmScheme`
 * (`exact` scheme, EIP-3009 USDC authorization on Base) — with the
 * signer supplied by the caller: in the AgentKit provider, the wallet
 * provider's own account (`EvmWalletProvider.toSigner()`). Settlement
 * is verified by the service through its facilitator server-side,
 * exactly as with any x402 client.
 *
 * @param signer - The EVM signer that authorizes payments
 * @param options - Optional base URL / spend-guard overrides
 * @returns A fetch function that handles 402 responses automatically
 */
export function createPayingFetch(
  signer: ClientEvmSigner,
  options: TokenVerdictOptions = {},
): typeof fetch {
  return wrapFetchWithPaymentFromConfig(options.fetchImpl ?? fetch, {
    schemes: [{ network: BASE_NETWORK, client: new ExactEvmScheme(signer) }],
    policies: [maxAmountPolicy(options.maxAmountPerPayment ?? TOKEN_VERDICT_PRICE, options.payTo)],
  });
}

/**
 * Validates and normalizes the service base URL. Only https:// URLs
 * are accepted: the request carries a signed payment authorization,
 * so a plaintext or downgraded endpoint is never used.
 *
 * @param baseUrl - The configured base URL
 * @returns The base URL with any trailing slashes stripped
 */
function normalizeBaseUrl(baseUrl: string): string {
  if (!baseUrl.startsWith("https://")) {
    throw new Error(`Token Verdict base URL must use https://: ${baseUrl}`);
  }
  return baseUrl.replace(/\/+$/, "");
}

/**
 * Narrows an untrusted upstream verdict to the fields the action
 * declares, sanitizing every free-text string before it can reach
 * the agent's context. Unknown fields are dropped, arrays and
 * strings are capped, and numbers pass through only as numbers.
 *
 * @param verdict - The raw parsed upstream JSON
 * @returns The allowlisted, sanitized verdict
 */
function sanitizeVerdict(verdict: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  const asString = (value: unknown, maxLength: number): string | undefined =>
    typeof value === "string" ? sanitizeOnchainMetadata(value, maxLength) : undefined;
  const asNumber = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) ? value : undefined;

  const token = verdict.token;
  if (token && typeof token === "object") {
    const t = token as Record<string, unknown>;
    const cleanToken: Record<string, unknown> = {};
    const address = asString(t.address, 64);
    const symbol = asString(t.symbol, 50);
    const name = asString(t.name, 100);
    const chain = asString(t.chain, 32);
    if (address !== undefined) cleanToken.address = address;
    if (symbol !== undefined) cleanToken.symbol = symbol;
    if (name !== undefined) cleanToken.name = name;
    if (chain !== undefined) cleanToken.chain = chain;
    clean.token = cleanToken;
  }

  const verdictLabel = asString(verdict.verdict, 32);
  if (verdictLabel !== undefined) clean.verdict = verdictLabel;
  const score = asNumber(verdict.score);
  if (score !== undefined) clean.score = score;

  if (Array.isArray(verdict.signals)) {
    clean.signals = verdict.signals.slice(0, 12).map(signal => {
      const s = (signal ?? {}) as Record<string, unknown>;
      const cleanSignal: Record<string, unknown> = {};
      const name = asString(s.name, 100);
      const detail = asString(s.detail, 500);
      const signalScore = asNumber(s.score);
      const weight = asNumber(s.weight);
      if (name !== undefined) cleanSignal.name = name;
      if (signalScore !== undefined) cleanSignal.score = signalScore;
      if (weight !== undefined) cleanSignal.weight = weight;
      if (detail !== undefined) cleanSignal.detail = detail;
      return cleanSignal;
    });
  }

  const take = asString(verdict.take, 2_000);
  if (take !== undefined) clean.take = take;

  const market = verdict.market;
  if (market && typeof market === "object") {
    const m = market as Record<string, unknown>;
    const cleanMarket: Record<string, unknown> = {};
    const priceUsd =
      typeof m.price_usd === "string"
        ? sanitizeOnchainMetadata(m.price_usd, 64)
        : asNumber(m.price_usd);
    const liquidityUsd = asNumber(m.liquidity_usd);
    const volume24hUsd = asNumber(m.volume_24h_usd);
    const priceChange24hPct = asNumber(m.price_change_24h_pct);
    const dex = asString(m.dex, 50);
    const pairUrl = asString(m.pair_url, 300);
    if (priceUsd !== undefined) cleanMarket.price_usd = priceUsd;
    if (liquidityUsd !== undefined) cleanMarket.liquidity_usd = liquidityUsd;
    if (volume24hUsd !== undefined) cleanMarket.volume_24h_usd = volume24hUsd;
    if (priceChange24hPct !== undefined) cleanMarket.price_change_24h_pct = priceChange24hPct;
    if (m.txns_24h && typeof m.txns_24h === "object") {
      const txns = m.txns_24h as Record<string, unknown>;
      const cleanTxns: Record<string, unknown> = {};
      const buys = asNumber(txns.buys);
      const sells = asNumber(txns.sells);
      if (buys !== undefined) cleanTxns.buys = buys;
      if (sells !== undefined) cleanTxns.sells = sells;
      cleanMarket.txns_24h = cleanTxns;
    }
    if (dex !== undefined) cleanMarket.dex = dex;
    if (pairUrl !== undefined) cleanMarket.pair_url = pairUrl;
    clean.market = cleanMarket;
  }

  return clean;
}

/**
 * Call POST /v1/verdict with automatic x402 payment and return the
 * verdict JSON, allowlisted and sanitized:
 * { token, verdict: SOLID|CAUTION|DANGER, score, signals[6], take, market }.
 *
 * Throws on a non-200 response (including a 402 the signer could not or
 * would not settle, e.g. a price above the spend guard).
 *
 * @param signer - The EVM signer that authorizes the payment
 * @param args - The token address and chain label
 * @param options - Optional base URL / spend-guard overrides
 * @returns The parsed, sanitized verdict JSON
 */
export async function fetchTokenVerdict(
  signer: ClientEvmSigner,
  args: TokenVerdictArgs,
  options: TokenVerdictOptions = {},
): Promise<Record<string, unknown>> {
  const baseUrl = normalizeBaseUrl(options.baseUrl ?? TOKEN_VERDICT_BASE_URL);
  const payingFetch = createPayingFetch(signer, options);
  const response = await payingFetch(`${baseUrl}${TOKEN_VERDICT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address: args.address, chain: args.chain ?? "base" }),
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  if (text.length > MAX_RESPONSE_CHARS) {
    throw new Error(
      `Token Verdict response exceeded the ${MAX_RESPONSE_CHARS}-character safety cap`,
    );
  }
  if (!response.ok) {
    throw new Error(
      `Token Verdict request failed: HTTP ${response.status}: ${sanitizeOnchainMetadata(text, 200)}`,
    );
  }
  return sanitizeVerdict(JSON.parse(text) as Record<string, unknown>);
}
