import { wrapFetchWithPaymentFromConfig, type PaymentPolicy } from "@x402/fetch";
import { ExactEvmScheme, type ClientEvmSigner } from "@x402/evm";
import { sanitizeOnchainMetadata } from "../../utils";
import type { CounterpartyReportArgs, PreTradeGuardArgs, ReceiptVerifyArgs } from "./schemas";
import {
  BASE_NETWORK,
  BASE_USDC_ADDRESS,
  COUNTERPARTY_REPORT_PATH,
  COUNTERPARTY_REPORT_PRICE,
  PRE_TRADE_GUARD_PATH,
  PRE_TRADE_GUARD_PRICE,
  RECEIPT_VERIFY_PATH,
  RECEIPT_VERIFY_PRICE,
  STALL_ROW_BASE_URL,
  STALL_ROW_PAY_TO,
  USDC_DECIMALS,
} from "./constants";

export interface PreTradeStackOptions {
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
  expectedPayTo: string = STALL_ROW_PAY_TO,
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
  options: PreTradeStackOptions = {},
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
    throw new Error(`Pre-Trade Stack base URL must use https://: ${baseUrl}`);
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
 * Recursively cleans an untrusted JSON value: strings are sanitized,
 * finite numbers and booleans pass through, arrays and objects are
 * capped in size and depth, and anything else is dropped.
 *
 * @param value - The untrusted value
 * @param depth - The current nesting depth
 * @returns The cleaned value, or undefined if it cannot be kept
 */
function cleanValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return sanitizeOnchainMetadata(value, 500);
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "boolean") return value;
  if (depth >= 5) return undefined;
  if (Array.isArray(value)) {
    return value
      .slice(0, 20)
      .map(item => cleanValue(item, depth + 1))
      .filter(item => item !== undefined);
  }
  const record = asRecord(value);
  if (record) {
    const clean: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      const cleaned = cleanValue(entry, depth + 1);
      if (cleaned !== undefined) clean[key] = cleaned;
    }
    return clean;
  }
  return undefined;
}

/**
 * Cleans a nested section object (per-leg detail) with cleanValue.
 *
 * @param value - The untrusted section value
 * @returns The cleaned section, or undefined
 */
function cleanSection(value: unknown): Record<string, unknown> | undefined {
  const cleaned = cleanValue(value);
  return asRecord(cleaned);
}

/**
 * Narrows the Pre-Trade Guard response to its declared fields,
 * sanitizing free text (itemized reasons, per-leg detail) before it
 * can reach the agent's context.
 *
 * @param result - The raw parsed upstream JSON
 * @returns The allowlisted, sanitized result
 */
function sanitizeGuardResult(result: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  const payTo = asString(result.pay_to, 64);
  if (payTo !== undefined) clean.pay_to = payTo;
  const verdict = asString(result.verdict, 32);
  if (verdict !== undefined) clean.verdict = verdict;
  const risk = asNumber(result.risk);
  if (risk !== undefined) clean.risk = risk;
  if (Array.isArray(result.reasons)) {
    clean.reasons = result.reasons
      .slice(0, 20)
      .map(reason => asString(reason, 500))
      .filter((reason): reason is string => reason !== undefined);
  }
  for (const key of ["catalog_history", "sanctions", "wallet"] as const) {
    const section = cleanSection(result[key]);
    if (section !== undefined) clean[key] = section;
  }
  return clean;
}

/**
 * Narrows the Receipt Verify response to its declared fields (the
 * payer, payTo, and amount read from the chain, plus settlement
 * status), sanitizing every string.
 *
 * @param result - The raw parsed upstream JSON
 * @returns The allowlisted, sanitized result
 */
function sanitizeReceiptResult(result: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const key of [
    "tx_hash",
    "payer",
    "payTo",
    "pay_to",
    "asset",
    "network",
    "status",
  ] as const) {
    const value = asString(result[key], 128);
    if (value !== undefined) clean[key] = value;
  }
  const amount = result.amount;
  if (typeof amount === "string") {
    clean.amount = sanitizeOnchainMetadata(amount, 64);
  } else {
    const numericAmount = asNumber(amount);
    if (numericAmount !== undefined) clean.amount = numericAmount;
  }
  for (const key of ["settled", "verified"] as const) {
    const flag = asBoolean(result[key]);
    if (flag !== undefined) clean[key] = flag;
  }
  const confirmations = asNumber(result.confirmations);
  if (confirmations !== undefined) clean.confirmations = confirmations;
  const blockNumber = asNumber(result.block_number);
  if (blockNumber !== undefined) clean.block_number = blockNumber;
  return clean;
}

/**
 * Sanitizes the Counterparty Report response. The report is a
 * composite of the other legs' outputs, so instead of a fixed key
 * list every value is recursively cleaned: strings are sanitized,
 * structure is size- and depth-capped, and non-JSON values are
 * dropped — no raw upstream text reaches the agent's context.
 *
 * @param result - The raw parsed upstream JSON
 * @returns The sanitized result
 */
function sanitizeReportResult(result: Record<string, unknown>): Record<string, unknown> {
  return (cleanValue(result) as Record<string, unknown>) ?? {};
}

/**
 * Shared paid POST: pays the route's x402 challenge, enforces the
 * HTTP-safety rules (https base URL, explicit timeout, no redirects),
 * caps the response size, and sanitizes the parsed body with the
 * given per-action sanitizer.
 *
 * @param signer - The EVM signer that authorizes the payment
 * @param path - The service route path
 * @param price - The route's known per-call price (spend-guard cap)
 * @param body - The JSON request body
 * @param options - Optional base URL / spend-guard overrides
 * @param sanitize - The per-action response sanitizer
 * @returns The parsed, sanitized response JSON
 */
async function postPaid(
  signer: ClientEvmSigner,
  path: string,
  price: string,
  body: Record<string, unknown>,
  options: PreTradeStackOptions,
  sanitize: (result: Record<string, unknown>) => Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const baseUrl = normalizeBaseUrl(options.baseUrl ?? STALL_ROW_BASE_URL);
  const payingFetch = createPayingFetch(signer, price, options);
  const response = await payingFetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  if (text.length > MAX_RESPONSE_CHARS) {
    throw new Error(
      `Pre-Trade Stack response exceeded the ${MAX_RESPONSE_CHARS}-character safety cap`,
    );
  }
  if (!response.ok) {
    throw new Error(
      `Request failed: HTTP ${response.status}: ${sanitizeOnchainMetadata(text, 200)}`,
    );
  }
  return sanitize(JSON.parse(text) as Record<string, unknown>);
}

/**
 * Call POST /v1/pre-trade-guard with automatic x402 payment and return
 * the screen JSON, allowlisted and sanitized:
 * { verdict: PROCEED|CAUTION|ABORT, risk, reasons, per-leg detail }.
 *
 * Throws on a non-200 response (including a 402 the signer could not or
 * would not settle, e.g. a price above the spend guard).
 *
 * @param signer - The EVM signer that authorizes the payment
 * @param args - The payTo screen inputs
 * @param options - Optional base URL / spend-guard overrides
 * @returns The parsed, sanitized response JSON
 */
export async function fetchPreTradeGuard(
  signer: ClientEvmSigner,
  args: PreTradeGuardArgs,
  options: PreTradeStackOptions = {},
): Promise<Record<string, unknown>> {
  return postPaid(
    signer,
    PRE_TRADE_GUARD_PATH,
    PRE_TRADE_GUARD_PRICE,
    {
      pay_to: args.pay_to,
      ...(args.amount !== undefined ? { amount: args.amount } : {}),
      ...(args.network ? { network: args.network } : {}),
      ...(args.resource ? { resource: args.resource } : {}),
    },
    options,
    sanitizeGuardResult,
  );
}

/**
 * Call POST /v1/counterparty-report with automatic x402 payment and
 * return the multi-leg counterparty report JSON, sanitized.
 *
 * Throws on a non-200 response (including a 402 the signer could not or
 * would not settle, e.g. a price above the spend guard).
 *
 * @param signer - The EVM signer that authorizes the payment
 * @param args - The counterparty report inputs
 * @param options - Optional base URL / spend-guard overrides
 * @returns The parsed, sanitized response JSON
 */
export async function fetchCounterpartyReport(
  signer: ClientEvmSigner,
  args: CounterpartyReportArgs,
  options: PreTradeStackOptions = {},
): Promise<Record<string, unknown>> {
  return postPaid(
    signer,
    COUNTERPARTY_REPORT_PATH,
    COUNTERPARTY_REPORT_PRICE,
    {
      pay_to: args.pay_to,
      ...(args.token_address ? { token_address: args.token_address } : {}),
      chain: args.chain ?? "base",
      ...(args.service_url ? { service_url: args.service_url } : {}),
    },
    options,
    sanitizeReportResult,
  );
}

/**
 * Call POST /v1/receipt-verify with automatic x402 payment and return
 * the receipt verification JSON for a Base transaction, allowlisted
 * and sanitized.
 *
 * Throws on a non-200 response (including a 402 the signer could not or
 * would not settle, e.g. a price above the spend guard).
 *
 * @param signer - The EVM signer that authorizes the payment
 * @param args - The transaction hash to verify
 * @param options - Optional base URL / spend-guard overrides
 * @returns The parsed, sanitized response JSON
 */
export async function fetchReceiptVerify(
  signer: ClientEvmSigner,
  args: ReceiptVerifyArgs,
  options: PreTradeStackOptions = {},
): Promise<Record<string, unknown>> {
  return postPaid(
    signer,
    RECEIPT_VERIFY_PATH,
    RECEIPT_VERIFY_PRICE,
    { tx_hash: args.tx_hash },
    options,
    sanitizeReceiptResult,
  );
}
