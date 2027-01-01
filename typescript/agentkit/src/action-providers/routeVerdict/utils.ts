import { wrapFetchWithPaymentFromConfig, type PaymentPolicy } from "@x402/fetch";
import { ExactEvmScheme, type ClientEvmSigner } from "@x402/evm";
import { sanitizeOnchainMetadata } from "../../utils";
import type { RouteVerdictArgs } from "./schemas";
import {
  BASE_NETWORK,
  BASE_USDC_ADDRESS,
  ROUTE_VERDICT_BASE_URL,
  ROUTE_VERDICT_PATH,
  ROUTE_VERDICT_PAY_TO,
  ROUTE_VERDICT_PRICE,
  USDC_DECIMALS,
} from "./constants";

export interface RouteVerdictOptions {
  /** Service base URL override (default: production). Must use https://. */
  baseUrl?: string;
  /**
   * Spend guard: the maximum amount authorized for a single call.
   * Defaults to each action's known price so a hostile or repriced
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
 * Converts a dollar amount ("$0.05") to atomic USDC units.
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
 * @param maxAmountPerPayment - The maximum amount authorized per call (e.g. "$0.05")
 * @param expectedPayTo - The only recipient a payment may go to
 * @returns A payment policy enforcing the cap and the pinned payTo
 */
export function maxAmountPolicy(
  maxAmountPerPayment: string,
  expectedPayTo: string = ROUTE_VERDICT_PAY_TO,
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
 * Build a fetch that pays x402 challenges automatically, capped at the
 * given per-call price.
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
 * @param price - The per-call spend cap for this call
 * @param options - Optional base URL / spend-guard overrides
 * @returns A fetch function that handles 402 responses automatically
 */
export function createPayingFetch(
  signer: ClientEvmSigner,
  price: string,
  options: RouteVerdictOptions = {},
): typeof fetch {
  return wrapFetchWithPaymentFromConfig(options.fetchImpl ?? fetch, {
    schemes: [{ network: BASE_NETWORK, client: new ExactEvmScheme(signer) }],
    policies: [maxAmountPolicy(options.maxAmountPerPayment ?? price, options.payTo)],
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
    throw new Error(`RouteVerdict base URL must use https://: ${baseUrl}`);
  }
  return baseUrl.replace(/\/+$/, "");
}

/**
 * Returns a value as a sanitized string, or undefined if it is not a string.
 *
 * @param value - The untrusted value
 * @param maxLength - The maximum length of the sanitized string
 * @returns The sanitized string, or undefined
 */
function asString(value: unknown, maxLength: number): string | undefined {
  return typeof value === "string" ? sanitizeOnchainMetadata(value, maxLength) : undefined;
}

/**
 * Returns a value as a finite number, or undefined if it is not one.
 *
 * @param value - The untrusted value
 * @returns The number, or undefined
 */
function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Returns a value as a boolean, or undefined if it is not one.
 *
 * @param value - The untrusted value
 * @returns The boolean, or undefined
 */
function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/**
 * Returns a value as a plain object record, or undefined if it is not one.
 *
 * @param value - The untrusted value
 * @returns The record, or undefined
 */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Narrows an untrusted upstream result to the fields the action
 * declares, sanitizing every free-text string (verdict reasons, the
 * target's discovery metadata, the diff note) before it can reach the
 * agent's context. Unknown fields are dropped and arrays are capped.
 *
 * @param result - The raw parsed upstream JSON
 * @returns The allowlisted, sanitized result
 */
function sanitizeResult(result: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};

  const resourceUrl = asString(result.resource_url, 300);
  if (resourceUrl !== undefined) clean.resource_url = resourceUrl;
  const verdict = asString(result.verdict, 32);
  if (verdict !== undefined) clean.verdict = verdict;
  const score = asNumber(result.score);
  if (score !== undefined) clean.score = score;

  if (Array.isArray(result.reasons)) {
    clean.reasons = result.reasons
      .slice(0, 20)
      .map(reason => asString(reason, 500))
      .filter((reason): reason is string => reason !== undefined);
  }

  const liveness = asRecord(result.liveness);
  if (liveness) {
    const cleanLiveness: Record<string, unknown> = {};
    const alive = asBoolean(liveness.alive);
    const httpStatus = asNumber(liveness.http_status);
    const latencyMs = asNumber(liveness.latency_ms);
    const parsesAsX402 = asBoolean(liveness.parses_as_x402);
    if (alive !== undefined) cleanLiveness.alive = alive;
    if (httpStatus !== undefined) cleanLiveness.http_status = httpStatus;
    if (latencyMs !== undefined) cleanLiveness.latency_ms = latencyMs;
    if (parsesAsX402 !== undefined) cleanLiveness.parses_as_x402 = parsesAsX402;
    clean.liveness = cleanLiveness;
  }

  const terms = asRecord(result.terms);
  if (terms) {
    const cleanTerms: Record<string, unknown> = {};
    for (const key of ["price", "network", "asset", "payTo"] as const) {
      const value = asString(terms[key], 100);
      if (value !== undefined) cleanTerms[key] = value;
    }
    clean.terms = cleanTerms;
  }

  const schemaQuality = asRecord(result.schema_quality);
  if (schemaQuality) {
    const cleanQuality: Record<string, unknown> = {};
    const qualityScore = asNumber(schemaQuality.score);
    if (qualityScore !== undefined) cleanQuality.score = qualityScore;
    if (Array.isArray(schemaQuality.deductions)) {
      cleanQuality.deductions = schemaQuality.deductions.slice(0, 20).map(deduction => {
        if (typeof deduction === "string") return sanitizeOnchainMetadata(deduction, 300);
        const record = asRecord(deduction);
        if (!record) return {};
        const cleanDeduction: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(record)) {
          if (typeof value === "string") {
            cleanDeduction[key] = sanitizeOnchainMetadata(value, 300);
          } else if (typeof value === "number" || typeof value === "boolean") {
            cleanDeduction[key] = value;
          }
        }
        return cleanDeduction;
      });
    }
    clean.schema_quality = cleanQuality;
  }

  const catalog = asRecord(result.catalog);
  if (catalog) {
    const cleanCatalog: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(catalog)) {
      const flag = asBoolean(value);
      if (flag !== undefined) cleanCatalog[key] = flag;
    }
    clean.catalog = cleanCatalog;
  }

  const diff = asRecord(result.diff);
  if (diff) {
    const cleanDiff: Record<string, unknown> = {};
    const changed = asBoolean(diff.changed);
    const note = asString(diff.note, 500);
    if (changed !== undefined) cleanDiff.changed = changed;
    if (note !== undefined) cleanDiff.note = note;
    if (Array.isArray(diff.changes)) {
      cleanDiff.changes = diff.changes
        .slice(0, 20)
        .map(change => asString(change, 300))
        .filter((change): change is string => change !== undefined);
    }
    clean.diff = cleanDiff;
  }

  return clean;
}

/**
 * Call POST /v1/check with automatic x402 payment and return the trust
 * verdict JSON, allowlisted and sanitized:
 * { verdict: TRUSTED|CAUTION|AVOID, score, reasons[],
 * liveness, terms, schema_quality, catalog, diff }.
 *
 * Throws on a non-200 response (including a 402 the signer could not or
 * would not settle, e.g. a price above the spend guard).
 *
 * @param signer - The EVM signer that authorizes the payment
 * @param args - The resource URL to audit
 * @param options - Optional base URL / spend-guard overrides
 * @returns The parsed, sanitized response JSON
 */
export async function fetchRouteVerdict(
  signer: ClientEvmSigner,
  args: RouteVerdictArgs,
  options: RouteVerdictOptions = {},
): Promise<Record<string, unknown>> {
  const baseUrl = normalizeBaseUrl(options.baseUrl ?? ROUTE_VERDICT_BASE_URL);
  const payingFetch = createPayingFetch(signer, ROUTE_VERDICT_PRICE, options);
  const response = await payingFetch(`${baseUrl}${ROUTE_VERDICT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ resource_url: args.resource_url }),
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  if (text.length > MAX_RESPONSE_CHARS) {
    throw new Error(
      `RouteVerdict response exceeded the ${MAX_RESPONSE_CHARS}-character safety cap`,
    );
  }
  if (!response.ok) {
    throw new Error(
      `Request failed: HTTP ${response.status}: ${sanitizeOnchainMetadata(text, 200)}`,
    );
  }
  return sanitizeResult(JSON.parse(text) as Record<string, unknown>);
}
