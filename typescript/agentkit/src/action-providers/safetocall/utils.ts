import {
  SAFETOCALL_FREE_TIER_MESSAGE_PREFIX,
  SAFETOCALL_MAX_EVIDENCE,
  SAFETOCALL_VERDICT_MEANING,
  SAFETOCALL_VERDICTS,
} from "./constants";
import { SafeToCallAnswer, SafeToCallPaymentRequired, SafeToCallVerdict } from "./types";

/**
 * Checks a verdict returned by the API against `no_flags_found | caution | stop` (exact match).
 * Any other value, including the word "safe", is unrecognized: there is no usable verdict and it is
 * never treated as no_flags_found.
 *
 * @param raw - The verdict value from the API answer
 * @returns The verdict (or null when missing/unrecognized) and the raw value when it was not recognized
 */
export function normalizeVerdict(raw: unknown): {
  verdict: SafeToCallVerdict | null;
  asReturned?: string;
} {
  if (typeof raw !== "string") {
    return { verdict: null };
  }
  if ((SAFETOCALL_VERDICTS as readonly string[]).includes(raw)) {
    return { verdict: raw as SafeToCallVerdict };
  }
  return { verdict: null, asReturned: raw };
}

/**
 * Returns why an answer is malformed, or null. `not_checked` is mandatory and never empty; a token
 * answer is no_flags_found only when `token.checks_passed` is true.
 *
 * @param answer - The API answer
 * @returns The reason the answer is malformed, or null
 */
export function malformedReason(answer: SafeToCallAnswer): string | null {
  if (!Array.isArray(answer.not_checked) || answer.not_checked.length === 0) {
    return "not_checked missing or empty";
  }
  const token = answer.token;
  if (
    answer.verdict === "no_flags_found" &&
    token &&
    typeof token === "object" &&
    token.checks_passed !== true
  ) {
    return "verdict no_flags_found on a token answer without token.checks_passed true";
  }
  return null;
}

/**
 * Returns the UTC day (YYYY-MM-DD) used by the free tier.
 *
 * @param date - The date to format (defaults to now)
 * @returns The UTC day string
 */
export function utcDay(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Builds the free-tier message that is signed with EIP-191 personal_sign.
 *
 * @param checksummedAddress - The EIP-55 checksummed signer address
 * @param day - The UTC day (YYYY-MM-DD)
 * @returns The message to sign
 */
export function freeTierMessage(checksummedAddress: string, day: string): string {
  return `${SAFETOCALL_FREE_TIER_MESSAGE_PREFIX}|${checksummedAddress}|${day}`;
}

/**
 * Builds the URL of a contract check.
 *
 * @param apiBaseUrl - API base URL
 * @param chainId - EVM chain id
 * @param address - Contract address
 * @param days - Optional look-back window in days
 * @returns The request URL
 */
export function buildCheckUrl(
  apiBaseUrl: string,
  chainId: number,
  address: string,
  days?: number,
): string {
  const base = apiBaseUrl.replace(/\/+$/, "");
  const url = `${base}/v1/contract/${chainId}/${address}`;
  return days === undefined ? url : `${url}?days=${days}`;
}

/**
 * Parses x402 payment requirements from a 402 response (PAYMENT-REQUIRED header, else the body).
 *
 * @param headerValue - Value of the PAYMENT-REQUIRED header, if any
 * @param bodyText - The response body text
 * @returns The payment requirements, or null when none could be parsed
 */
export function parsePaymentRequired(
  headerValue: string | null,
  bodyText: string,
): SafeToCallPaymentRequired | null {
  if (headerValue) {
    try {
      return JSON.parse(Buffer.from(headerValue, "base64").toString("utf8"));
    } catch {
      // fall through to the body
    }
  }
  try {
    const body = JSON.parse(bodyText);
    if (body && typeof body === "object" && ("accepts" in body || "x402Version" in body)) {
      return body as SafeToCallPaymentRequired;
    }
  } catch {
    // not JSON
  }
  return null;
}

/**
 * Keeps only the fields of each payment option that are useful to read.
 *
 * @param required - The parsed payment requirements
 * @returns A compact list of payment options
 */
export function summarizePaymentOptions(
  required: SafeToCallPaymentRequired | null,
): Array<Record<string, unknown>> {
  if (!required?.accepts || !Array.isArray(required.accepts)) {
    return [];
  }
  return required.accepts.map(option => ({
    scheme: option.scheme,
    network: option.network,
    asset: option.asset,
    amount: option.amount ?? option.maxAmountRequired,
    payTo: option.payTo,
  }));
}

/**
 * Parses a response body as JSON, falling back to the raw text.
 *
 * @param text - Response body
 * @returns Parsed JSON or the original text
 */
export function parseBody(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Normalizes evidence links to `{label, what, url}` (`label === what`): `label` is read first,
 * then `what`. Entries that are not objects are dropped.
 *
 * @param raw - The evidence value from the API answer
 * @returns The evidence links
 */
export function normalizeEvidence(raw: unknown): { label: string; what: string; url: string }[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .filter(
      (e): e is Record<string, unknown> => typeof e === "object" && e !== null && !Array.isArray(e),
    )
    .map(e => {
      const label =
        typeof e.label === "string" ? e.label : typeof e.what === "string" ? e.what : "";
      return { label, what: label, url: typeof e.url === "string" ? e.url : "" };
    });
}

/**
 * Formats a SafeToCall answer for the agent: verdict, its meaning, the request, the not_checked list
 * and a bounded evidence list, followed by the rest of the answer unchanged (checked_at_block,
 * verdict_signals, unknowns, token, pending_changes, billing, signature, ...). Fails closed: the
 * verdict is null when the server value is not recognized or the answer is malformed.
 *
 * @param answer - The API answer
 * @param request - The request that produced it
 * @param request.chainId - EVM chain id
 * @param request.address - Contract address
 * @param request.days - Look-back window, if given
 * @returns The formatted answer object
 */
export function formatAnswer(
  answer: SafeToCallAnswer,
  request: { chainId: number; address: string; days?: number },
): Record<string, unknown> {
  const normalized = normalizeVerdict(answer.verdict);
  const malformed = normalized.verdict === null ? null : malformedReason(answer);
  const verdict = malformed ? null : normalized.verdict;
  const evidence = normalizeEvidence(answer.evidence);
  const rest: Record<string, unknown> = { ...answer };
  delete rest.verdict;
  delete rest.reason;
  delete rest.evidence;
  delete rest.not_checked;

  let verdictMeaning: string;
  if (verdict) {
    verdictMeaning = SAFETOCALL_VERDICT_MEANING[verdict];
  } else if (malformed) {
    verdictMeaning = `answer malformed (${malformed}); treated as no verdict`;
  } else {
    verdictMeaning = "verdict missing or not recognized; treated as no verdict";
  }

  return {
    verdict,
    ...(normalized.asReturned !== undefined ? { verdict_as_returned: normalized.asReturned } : {}),
    ...(malformed ? { malformed } : {}),
    verdict_meaning: verdictMeaning,
    reason: answer.reason ?? null,
    request: { chain_id: request.chainId, address: request.address, days: request.days ?? null },
    not_checked: Array.isArray(answer.not_checked) ? answer.not_checked : [],
    evidence: evidence.slice(0, SAFETOCALL_MAX_EVIDENCE),
    ...(evidence.length > SAFETOCALL_MAX_EVIDENCE
      ? { evidence_truncated: evidence.length - SAFETOCALL_MAX_EVIDENCE }
      : {}),
    ...rest,
  };
}
