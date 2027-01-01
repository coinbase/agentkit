import { wrapFetchWithPaymentFromConfig, type PaymentPolicy } from "@x402/fetch";
import { ExactEvmScheme, type ClientEvmSigner } from "@x402/evm";
import { sanitizeOnchainMetadata } from "../../utils";
import type { CounterpartyReportArgs, PreTradeGuardArgs, ReceiptVerifyArgs } from "./schemas";
import {
  BASE_NETWORK,
  BASE_USDC_ADDRESS,
  COUNTERPARTY_REPORT_PATH,
  COUNTERPARTY_REPORT_PRICE,
  PREFLIGHT_PATH,
  PREFLIGHT_PRICE,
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
 * Returns an array of sanitized strings from an untrusted array value.
 *
 * @param value - The untrusted value
 * @param maxItems - The maximum number of items to keep
 * @param maxLength - The maximum length of each sanitized string
 * @returns The sanitized strings (empty when the value is not an array)
 */
function asStringArray(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, maxItems)
    .map(item => asString(item, maxLength))
    .filter((item): item is string => item !== undefined);
}

/**
 * Copies the named string fields from an untrusted record, sanitized.
 *
 * @param record - The untrusted record
 * @param clean - The output record being built
 * @param keys - The field names to copy
 * @param maxLength - The maximum length of each sanitized string
 */
function copyStrings(
  record: Record<string, unknown>,
  clean: Record<string, unknown>,
  keys: readonly string[],
  maxLength = 500,
): void {
  for (const key of keys) {
    const value = asString(record[key], maxLength);
    if (value !== undefined) clean[key] = value;
  }
}

/**
 * Copies the named numeric fields from an untrusted record.
 *
 * @param record - The untrusted record
 * @param clean - The output record being built
 * @param keys - The field names to copy
 */
function copyNumbers(
  record: Record<string, unknown>,
  clean: Record<string, unknown>,
  keys: readonly string[],
): void {
  for (const key of keys) {
    const value = asNumber(record[key]);
    if (value !== undefined) clean[key] = value;
  }
}

/**
 * Copies the named boolean fields from an untrusted record.
 *
 * @param record - The untrusted record
 * @param clean - The output record being built
 * @param keys - The field names to copy
 */
function copyBooleans(
  record: Record<string, unknown>,
  clean: Record<string, unknown>,
  keys: readonly string[],
): void {
  for (const key of keys) {
    const value = asBoolean(record[key]);
    if (value !== undefined) clean[key] = value;
  }
}

/**
 * Narrows the Preflight response (POST /v1/preflight) to the route's
 * declared fields, sanitizing free text (reason details, limits)
 * before it can reach the agent's context. Map-shaped sub-objects
 * whose keys are data rather than schema (the parsed quote, catalogue
 * presence, the payTo flag entry) are kept as bounded cleaned
 * sections under their fixed field names.
 *
 * @param result - The raw parsed upstream JSON
 * @returns The allowlisted, sanitized result
 */
function sanitizePreflightResult(result: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  const target = asRecord(result.target);
  if (target) {
    const cleanTarget: Record<string, unknown> = {};
    copyStrings(target, cleanTarget, ["type"], 32);
    copyStrings(target, cleanTarget, ["value"], 500);
    clean.target = cleanTarget;
  }
  copyStrings(result, clean, ["verdict", "decision"], 32);
  if (Array.isArray(result.reason_codes)) {
    clean.reason_codes = asStringArray(result.reason_codes, 20, 64);
  }
  if (Array.isArray(result.reasons)) {
    clean.reasons = result.reasons
      .slice(0, 20)
      .map(reason => {
        const record = asRecord(reason);
        if (!record) return undefined;
        const cleanReason: Record<string, unknown> = {};
        copyStrings(record, cleanReason, ["code"], 64);
        copyStrings(record, cleanReason, ["detail"], 500);
        return cleanReason;
      })
      .filter(reason => reason !== undefined);
  }
  const evidence = asRecord(result.evidence);
  if (evidence) {
    const cleanEvidence: Record<string, unknown> = {};
    copyNumbers(evidence, cleanEvidence, ["observations", "evidence_age_seconds"]);
    copyStrings(evidence, cleanEvidence, ["evidence_as_of"], 64);
    copyStrings(evidence, cleanEvidence, ["evidence_state", "confidence"], 32);
    clean.evidence = cleanEvidence;
  }
  const tier = asRecord(result.tier);
  if (tier) {
    const cleanTier: Record<string, unknown> = {};
    copyStrings(tier, cleanTier, ["name"], 64);
    copyNumbers(tier, cleanTier, ["price_usd"]);
    copyStrings(tier, cleanTier, ["note"], 500);
    clean.tier = cleanTier;
  }
  copyBooleans(result, clean, ["payment_made_by_this_check"]);
  const quote = cleanSection(result.quote);
  if (quote !== undefined) clean.quote = quote;
  const liveness = asRecord(result.liveness);
  if (liveness) {
    const cleanLiveness: Record<string, unknown> = {};
    copyNumbers(liveness, cleanLiveness, ["http_status", "x402_version"]);
    copyBooleans(liveness, cleanLiveness, ["challenge_found"]);
    const sdkCompat = cleanSection(liveness.sdk_compat);
    if (sdkCompat !== undefined) cleanLiveness.sdk_compat = sdkCompat;
    if (Array.isArray(liveness.defects)) {
      cleanLiveness.defects = liveness.defects
        .slice(0, 20)
        .map(defect => cleanSection(defect))
        .filter(defect => defect !== undefined);
    }
    clean.liveness = cleanLiveness;
  }
  const paytoFlag = cleanSection(result.payto_flag);
  if (paytoFlag !== undefined) clean.payto_flag = paytoFlag;
  const presence = cleanSection(result.presence);
  if (presence !== undefined) clean.presence = presence;
  const proof = asRecord(result.delivery_proof);
  if (proof) {
    const cleanProof: Record<string, unknown> = {};
    copyNumbers(proof, cleanProof, [
      "checks_recorded",
      "patrol_open_defect_count",
      "patrol_recovery_count",
    ]);
    const byStatus = cleanSection(proof.by_status);
    if (byStatus !== undefined) cleanProof.by_status = byStatus;
    copyStrings(proof, cleanProof, ["first_checked_at", "last_checked_at"], 64);
    if (Array.isArray(proof.patrol_open_defects)) {
      cleanProof.patrol_open_defects = proof.patrol_open_defects
        .slice(0, 20)
        .map(defect => cleanValue(defect))
        .filter(defect => defect !== undefined);
    }
    if (Array.isArray(proof.patrol_recoveries)) {
      cleanProof.patrol_recoveries = proof.patrol_recoveries
        .slice(0, 20)
        .map(recovery => cleanValue(recovery))
        .filter(recovery => recovery !== undefined);
    }
    if (Array.isArray(proof.patrol_receipt_ids)) {
      cleanProof.patrol_receipt_ids = asStringArray(proof.patrol_receipt_ids, 20, 128);
    }
    const provenance = cleanValue(proof.patrol_provenance);
    if (provenance !== undefined) cleanProof.patrol_provenance = provenance;
    copyBooleans(proof, cleanProof, ["has_data"]);
    clean.delivery_proof = cleanProof;
  }
  const limits = asString(result.limits, 2000);
  if (limits !== undefined) clean.limits = limits;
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
 * Sanitizes one report leg's wallet result (StallRow wallet snapshot):
 * balances, holdings, and the activity window, field by field.
 *
 * @param result - The untrusted leg result
 * @returns The allowlisted, sanitized result
 */
function sanitizeWalletLeg(result: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  copyStrings(result, clean, [
    "address",
    "eth_balance",
    "eth_balance_wei",
    "eth_balance_source",
    "first_activity",
    "last_activity",
    "note",
  ]);
  const nonce = result.outgoing_tx_count_nonce;
  if (nonce === null) {
    clean.outgoing_tx_count_nonce = null;
  } else {
    copyNumbers(result, clean, ["outgoing_tx_count_nonce"]);
  }
  const isContract = result.is_contract;
  if (typeof isContract === "boolean" || typeof isContract === "string") {
    clean.is_contract =
      typeof isContract === "boolean" ? isContract : sanitizeOnchainMetadata(isContract, 32);
  }
  if (Array.isArray(result.token_balances)) {
    clean.token_balances = result.token_balances
      .slice(0, 10)
      .map(token => {
        const record = asRecord(token);
        if (!record) return undefined;
        const cleanToken: Record<string, unknown> = {};
        copyStrings(record, cleanToken, ["address", "name", "symbol", "balance", "balance_raw"]);
        copyNumbers(record, cleanToken, ["decimals"]);
        return cleanToken;
      })
      .filter(token => token !== undefined);
  } else {
    copyStrings(result, clean, ["token_balances"], 32);
  }
  const sources = asRecord(result.sources);
  if (sources) {
    const cleanSources: Record<string, unknown> = {};
    copyStrings(sources, cleanSources, ["eth_balance", "token_balances", "activity_window"], 32);
    clean.sources = cleanSources;
  }
  return clean;
}

/**
 * Sanitizes one sanctions-source record (the OFAC snapshot record or
 * the GoPlus address-security record) to its declared fields.
 *
 * @param record - The untrusted source record
 * @returns The allowlisted, sanitized record
 */
function sanitizeScreenSource(record: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  copyStrings(record, clean, [
    "source",
    "source_label",
    "source_url",
    "status",
    "detail",
    "snapshot_date",
    "snapshot_source",
    "data_source",
    "checked_at",
    "error",
  ]);
  const matched = record.matched;
  if (typeof matched === "boolean" || matched === null) clean.matched = matched;
  copyNumbers(record, clean, ["snapshot_entries"]);
  if (Array.isArray(record.flags)) {
    clean.flags = asStringArray(record.flags, 20, 64);
  }
  const isContract = record.is_contract;
  if (typeof isContract === "boolean" || isContract === null) clean.is_contract = isContract;
  return clean;
}

/**
 * Sanitizes the report's sanctions leg result: the dual-source screen
 * (bundled OFAC SDN snapshot + GoPlus), cited per source.
 *
 * @param result - The untrusted leg result
 * @returns The allowlisted, sanitized result
 */
function sanitizeSanctionsLeg(result: Record<string, unknown>): Record<string, unknown> {
  const clean = sanitizeScreenSource(result);
  if (Array.isArray(result.sources)) {
    clean.sources = result.sources
      .slice(0, 4)
      .map(source => {
        const record = asRecord(source);
        return record ? sanitizeScreenSource(record) : undefined;
      })
      .filter(source => source !== undefined);
  }
  const secondSource = asRecord(result.second_source);
  if (secondSource) clean.second_source = sanitizeScreenSource(secondSource);
  if (Array.isArray(result.flagged_by)) {
    clean.flagged_by = asStringArray(result.flagged_by, 4, 64);
  }
  copyBooleans(result, clean, ["flagged"]);
  return clean;
}

/**
 * Sanitizes the report's index leg result (Verdict Index history for
 * the payTo across the catalog snapshots the service holds).
 *
 * @param result - The untrusted leg result
 * @returns The allowlisted, sanitized result
 */
function sanitizeIndexLeg(result: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  copyStrings(result, clean, ["status", "detail", "first_seen_at"]);
  copyNumbers(result, clean, [
    "snapshots_held",
    "listed_now",
    "history_observed_seconds",
    "listings_added_in_window",
    "listings_removed_in_window",
    "calls30d",
    "payers30d",
  ]);
  copyBooleans(result, clean, ["ever_listed", "first_seen_is_newest"]);
  const window = result.window;
  if (typeof window === "string") {
    clean.window = sanitizeOnchainMetadata(window, 128);
  } else {
    const cleanWindow = cleanSection(window);
    if (cleanWindow !== undefined) clean.window = cleanWindow;
  }
  for (const key of ["rotations_in", "rotations_out"] as const) {
    if (Array.isArray(result[key])) {
      clean[key] = result[key]
        .slice(0, 20)
        .map(rotation => {
          const record = asRecord(rotation);
          if (!record) return undefined;
          const cleanRotation: Record<string, unknown> = {};
          copyStrings(record, cleanRotation, ["resource", "from_pay_to", "to_pay_to", "at"]);
          return cleanRotation;
        })
        .filter(rotation => rotation !== undefined);
    }
  }
  if (Array.isArray(result.networks)) {
    clean.networks = asStringArray(result.networks, 10, 64);
  }
  const resource = asRecord(result.resource);
  if (resource) {
    const cleanResource: Record<string, unknown> = {};
    copyStrings(resource, cleanResource, ["resource", "current_pay_to"]);
    copyBooleans(resource, cleanResource, ["seen_in_window", "listed_now", "pay_to_matches"]);
    if (Array.isArray(resource.history)) {
      cleanResource.history = resource.history
        .slice(0, 20)
        .map(entry => {
          const record = asRecord(entry);
          if (!record) return undefined;
          const cleanEntry: Record<string, unknown> = {};
          copyStrings(record, cleanEntry, ["at", "pay_to"]);
          return cleanEntry;
        })
        .filter(entry => entry !== undefined);
    }
    clean.resource = cleanResource;
  } else if (result.resource === null) {
    clean.resource = null;
  }
  return clean;
}

/**
 * Sanitizes the report's Token Verdict leg result to the verdict
 * service's declared fields (token, verdict, score, signals, take,
 * market) — the same allowlist the Token Verdict action applies.
 *
 * @param result - The untrusted leg result
 * @returns The allowlisted, sanitized result
 */
function sanitizeTokenVerdictLeg(result: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  const token = asRecord(result.token);
  if (token) {
    const cleanToken: Record<string, unknown> = {};
    copyStrings(token, cleanToken, ["address", "symbol", "name", "chain"]);
    clean.token = cleanToken;
  }
  copyStrings(result, clean, ["verdict", "take"]);
  copyNumbers(result, clean, ["score"]);
  if (Array.isArray(result.signals)) {
    clean.signals = result.signals
      .slice(0, 20)
      .map(signal => {
        const record = asRecord(signal);
        if (!record) return undefined;
        const cleanSignal: Record<string, unknown> = {};
        copyStrings(record, cleanSignal, ["name", "detail"]);
        copyNumbers(record, cleanSignal, ["score", "weight"]);
        return cleanSignal;
      })
      .filter(signal => signal !== undefined);
  }
  const market = asRecord(result.market);
  if (market) {
    const cleanMarket: Record<string, unknown> = {};
    copyNumbers(market, cleanMarket, [
      "price_usd",
      "liquidity_usd",
      "volume_24h_usd",
      "price_change_24h_pct",
    ]);
    copyStrings(market, cleanMarket, ["dex", "pair_url"]);
    const txns = asRecord(market.txns_24h);
    if (txns) {
      const cleanTxns: Record<string, unknown> = {};
      copyNumbers(txns, cleanTxns, ["buys", "sells"]);
      cleanMarket.txns_24h = cleanTxns;
    }
    clean.market = cleanMarket;
  }
  return clean;
}

/**
 * Sanitizes the report's LockSmith leg result to the audit service's
 * declared fields (verdict, summary, observed terms, per-check rows).
 *
 * @param result - The untrusted leg result
 * @returns The allowlisted, sanitized result
 */
function sanitizeLocksmithLeg(result: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  copyBooleans(result, clean, ["ok"]);
  copyStrings(result, clean, ["mode", "service", "audit_version", "target", "scope_note"]);
  const verdict = result.verdict;
  if (typeof verdict === "string") {
    clean.verdict = sanitizeOnchainMetadata(verdict, 64);
  } else {
    const cleanVerdict = cleanSection(verdict);
    if (cleanVerdict !== undefined) clean.verdict = cleanVerdict;
  }
  const summary = asRecord(result.summary);
  if (summary) {
    const cleanSummary: Record<string, unknown> = {};
    copyNumbers(summary, cleanSummary, ["passed", "findings", "not_tested"]);
    copyStrings(summary, cleanSummary, ["worst_severity"], 32);
    clean.summary = cleanSummary;
  }
  const terms = asRecord(result.terms_observed);
  if (terms) {
    const cleanTerms: Record<string, unknown> = {};
    copyStrings(terms, cleanTerms, ["price", "amount_units", "network", "asset", "pay_to"]);
    clean.terms_observed = cleanTerms;
  }
  if (Array.isArray(result.checks)) {
    clean.checks = result.checks
      .slice(0, 30)
      .map(check => {
        const record = asRecord(check);
        if (!record) return undefined;
        const cleanCheck: Record<string, unknown> = {};
        copyStrings(record, cleanCheck, ["id", "name", "status", "detail", "severity", "fix"]);
        return cleanCheck;
      })
      .filter(check => check !== undefined);
  }
  copyNumbers(result, clean, ["probes_used"]);
  return clean;
}

/**
 * Sanitizes the report's ListSmith leg result to the grading
 * service's declared fields (score, defects, schema quality, SDK
 * validation). The observed `terms` block is a map of the target's
 * declared payment terms, kept as a bounded cleaned section.
 *
 * @param result - The untrusted leg result
 * @returns The allowlisted, sanitized result
 */
function sanitizeListsmithLeg(result: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  copyStrings(result, clean, ["resource_url", "graded_at"]);
  copyBooleans(result, clean, ["reachable", "x402_valid", "extension_present", "fix_available"]);
  copyNumbers(result, clean, ["http_status", "score"]);
  const terms = cleanSection(result.terms);
  if (terms !== undefined) clean.terms = terms;
  const sdk = asRecord(result.sdk_validation);
  if (sdk) {
    const cleanSdk: Record<string, unknown> = {};
    copyBooleans(sdk, cleanSdk, ["ran", "consistency_valid", "spec_valid"]);
    if (Array.isArray(sdk.errors)) {
      cleanSdk.errors = asStringArray(sdk.errors, 20, 500);
    }
    clean.sdk_validation = cleanSdk;
  }
  const schemaQuality = asRecord(result.schema_quality);
  if (schemaQuality) {
    const cleanQuality: Record<string, unknown> = {};
    copyBooleans(schemaQuality, cleanQuality, ["extension_present", "hollow"]);
    copyNumbers(schemaQuality, cleanQuality, ["score"]);
    if (Array.isArray(schemaQuality.deductions)) {
      cleanQuality.deductions = schemaQuality.deductions
        .slice(0, 20)
        .map(deduction => cleanValue(deduction))
        .filter(deduction => deduction !== undefined);
    }
    clean.schema_quality = cleanQuality;
  }
  if (Array.isArray(result.defects)) {
    clean.defects = result.defects
      .slice(0, 30)
      .map(defect => {
        const record = asRecord(defect);
        if (!record) return undefined;
        const cleanDefect: Record<string, unknown> = {};
        copyStrings(record, cleanDefect, ["name", "severity", "detail"]);
        return cleanDefect;
      })
      .filter(defect => defect !== undefined);
  }
  return clean;
}

/**
 * Sanitizes one report leg: the fixed leg envelope (status, error,
 * http_status, headline) plus the leg's own allowlisted result.
 *
 * @param value - The untrusted leg value
 * @param sanitizeResult - The leg-specific result sanitizer
 * @returns The sanitized leg, or undefined if it is not an object
 */
function sanitizeLeg(
  value: unknown,
  sanitizeResult: (result: Record<string, unknown>) => Record<string, unknown>,
): Record<string, unknown> | undefined {
  const leg = asRecord(value);
  if (!leg) return undefined;
  const clean: Record<string, unknown> = {};
  copyStrings(leg, clean, ["status"], 32);
  copyStrings(leg, clean, ["error"], 200);
  copyNumbers(leg, clean, ["http_status"]);
  copyStrings(leg, clean, ["headline"], 500);
  const result = asRecord(leg.result);
  if (result) clean.result = sanitizeResult(result);
  return clean;
}

/**
 * Sanitizes the Counterparty Report response against the report's
 * declared structure (POST /v1/counterparty-report): the report
 * envelope and each leg — wallet, sanctions, index, token_verdict,
 * locksmith, listsmith — is narrowed to its service's own declared
 * fields with free text sanitized, so no raw upstream text reaches
 * the agent's context.
 *
 * @param result - The raw parsed upstream JSON
 * @returns The allowlisted, sanitized result
 */
function sanitizeReportResult(result: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  copyStrings(result, clean, [
    "pay_to",
    "chain",
    "network",
    "token_address",
    "service_url",
    "listing_url",
    "generated_at",
  ]);
  for (const key of ["legs_ok", "legs_failed", "legs_unavailable", "legs_not_requested"] as const) {
    if (Array.isArray(result[key])) {
      clean[key] = asStringArray(result[key], 6, 32);
    }
  }
  const legs = asRecord(result.legs);
  if (legs) {
    const cleanLegs: Record<string, unknown> = {};
    const wallet = sanitizeLeg(legs.wallet, sanitizeWalletLeg);
    if (wallet !== undefined) cleanLegs.wallet = wallet;
    const sanctions = sanitizeLeg(legs.sanctions, sanitizeSanctionsLeg);
    if (sanctions !== undefined) cleanLegs.sanctions = sanctions;
    const index = sanitizeLeg(legs.index, sanitizeIndexLeg);
    if (index !== undefined) cleanLegs.index = index;
    const tokenVerdict = sanitizeLeg(legs.token_verdict, sanitizeTokenVerdictLeg);
    if (tokenVerdict !== undefined) cleanLegs.token_verdict = tokenVerdict;
    const locksmith = sanitizeLeg(legs.locksmith, sanitizeLocksmithLeg);
    if (locksmith !== undefined) cleanLegs.locksmith = locksmith;
    const listsmith = sanitizeLeg(legs.listsmith, sanitizeListsmithLeg);
    if (listsmith !== undefined) cleanLegs.listsmith = listsmith;
    clean.legs = cleanLegs;
  }
  const limits = asString(result.limits, 2000);
  if (limits !== undefined) clean.limits = limits;
  return clean;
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
 * Call POST /v1/preflight with automatic x402 payment and return
 * the preflight JSON, allowlisted and sanitized:
 * { verdict: GO|CAUTION|AVOID, decision, reasons, evidence, ... }.
 * Preflight is the successor to the retired /v1/pre-trade-guard
 * route: it judges the endpoint or seller origin about to be paid
 * (live 402 quote and liveness, payTo flag screen, catalogue
 * presence, delivery proof) rather than a bare payTo.
 *
 * Throws on a non-200 response (including a 402 the signer could not or
 * would not settle, e.g. a price above the spend guard).
 *
 * @param signer - The EVM signer that authorizes the payment
 * @param args - The preflight target (exactly one of url / origin)
 * @param options - Optional base URL / spend-guard overrides
 * @returns The parsed, sanitized response JSON
 */
export async function fetchPreflight(
  signer: ClientEvmSigner,
  args: PreTradeGuardArgs,
  options: PreTradeStackOptions = {},
): Promise<Record<string, unknown>> {
  return postPaid(
    signer,
    PREFLIGHT_PATH,
    PREFLIGHT_PRICE,
    {
      ...(args.url ? { url: args.url } : {}),
      ...(args.origin ? { origin: args.origin } : {}),
    },
    options,
    sanitizePreflightResult,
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
