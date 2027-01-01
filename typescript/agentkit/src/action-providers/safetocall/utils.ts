import { ANSWER_FIELDS, NOT_CHECKED_FIELD, REASON_FIELD } from "./answerFields";
import {
  SAFETOCALL_FREE_TIER_MESSAGE_PREFIX,
  SAFETOCALL_MAX_EVIDENCE,
  SAFETOCALL_MAX_PAYMENT_OPTIONS,
  SAFETOCALL_MAX_TEXT_LENGTH,
  SAFETOCALL_VERDICT_MEANING,
  SAFETOCALL_VERDICTS,
} from "./constants";
import {
  address,
  cleanText,
  FieldReader,
  hasOwn,
  identifier,
  isRecord,
  list,
  matching,
  newOmittedCounts,
  object,
  OmittedCounts,
  readList,
} from "./sanitize";
import { SafeToCallPaymentRequired, SafeToCallRequest, SafeToCallVerdict } from "./types";

// https only, a host name with a top-level domain, no credentials, no whitespace, quotes, brackets or
// non-ASCII characters, at most 300 characters.
const EVIDENCE_URL_REGEX =
  /^(?=.{1,300}$)https:\/\/(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?::\d{1,5})?(?:[/?#][A-Za-z0-9._~:/?#@!$&*+,;=%-]*)?$/;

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
 * Checks whether an answer names another address or chain than the one that was asked about. Looks at
 * the answer itself, its `query` block and its signed message, as far as they are present.
 *
 * @param answer - The API answer
 * @param request - The request
 * @returns True when an address or chain id is present and differs
 */
function isForOtherTarget(answer: Record<string, unknown>, request: SafeToCallRequest): boolean {
  const places: unknown[] = [answer, answer.query];
  if (isRecord(answer.signature) && typeof answer.signature.message === "string") {
    places.push(parseBody(answer.signature.message));
  }
  return places.filter(isRecord).some(({ address, chain_id: chainId }) => {
    const otherAddress =
      (address ?? null) !== null &&
      !(typeof address === "string" && address.toLowerCase() === request.address.toLowerCase());
    return otherAddress || ((chainId ?? null) !== null && chainId !== request.chainId);
  });
}

/**
 * Returns why an answer cannot be used as a verdict, or null. `reason` and `not_checked` are
 * mandatory and need readable text; the sections a verdict rests on need the right type; a token
 * answer is no_flags_found only when `token.checks_passed` is true, and an unfinished check
 * (`complete` present and not true) is never no_flags_found.
 *
 * @param answer - The API answer
 * @param request - The request, to check that the answer is about the same address and chain
 * @returns The reason the answer is malformed, or null
 */
export function malformedReason(answer: unknown, request?: SafeToCallRequest): string | null {
  if (!isRecord(answer)) {
    return "answer is not a JSON object";
  }
  if (request && isForOtherTarget(answer, request)) {
    return "answer is for a different address or chain than requested";
  }
  const scratch = newOmittedCounts();
  if (readList(answer.not_checked, NOT_CHECKED_FIELD, scratch).items.length === 0) {
    return "not_checked missing or empty";
  }
  if (REASON_FIELD(answer.reason, scratch) === null) {
    return "reason missing or empty";
  }
  for (const key of ["unknowns", "verdict_signals"]) {
    if ((answer[key] ?? null) !== null && !Array.isArray(answer[key])) {
      return `${key} is not a list`;
    }
  }
  for (const key of ["flags", "pending_changes", "token"]) {
    if ((answer[key] ?? null) !== null && !isRecord(answer[key])) {
      return `${key} is not an object`;
    }
  }
  if (answer.verdict === "no_flags_found") {
    if (isRecord(answer.token) && answer.token.checks_passed !== true) {
      return "verdict no_flags_found on a token answer without token.checks_passed true";
    }
    if (hasOwn(answer, "complete") && answer.complete !== true) {
      return "verdict no_flags_found on an unfinished check (complete is not true)";
    }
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
      const decoded = JSON.parse(Buffer.from(headerValue, "base64").toString("utf8"));
      if (isRecord(decoded)) {
        return decoded;
      }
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

const PAYMENT_OPTION_FIELD = list(
  object({
    scheme: identifier,
    network: identifier,
    asset: address,
    amount: matching(/^\d{1,78}$/),
    payTo: address,
  }),
  SAFETOCALL_MAX_PAYMENT_OPTIONS,
);

/**
 * Keeps only the fields of each payment option that are useful to read, each in its expected format
 * (null otherwise).
 *
 * @param required - The parsed payment requirements
 * @returns A bounded list of payment options and the number left out
 */
export function summarizePaymentOptions(required: SafeToCallPaymentRequired | null): {
  options: Array<Record<string, unknown>>;
  left: number;
} {
  if (!required?.accepts || !Array.isArray(required.accepts)) {
    return { options: [], left: 0 };
  }
  const options = required.accepts.map(option =>
    isRecord(option)
      ? {
          scheme: option.scheme ?? null,
          network: option.network ?? null,
          asset: option.asset ?? null,
          amount: option.amount ?? option.maxAmountRequired ?? null,
          payTo: option.payTo ?? null,
        }
      : option,
  );
  const { items, left } = readList(options, PAYMENT_OPTION_FIELD, newOmittedCounts());
  return { options: items as Array<Record<string, unknown>>, left };
}

/**
 * Parses a text as JSON, falling back to the text itself.
 *
 * @param value - The text
 * @returns Parsed JSON or the original text
 */
export function parseBody(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/**
 * Keeps the readable part of an error body: the cleaned and bounded `error`, `message` and `detail`
 * texts of a JSON object (other fields are counted in `fields_omitted`), or a cleaned and bounded
 * text.
 *
 * @param bodyText - The response body
 * @returns The details, or null when there is nothing readable
 */
export function errorDetails(bodyText: string): Record<string, unknown> | string | null {
  const body = parseBody(bodyText);
  if (!isRecord(body)) {
    return cleanText(bodyText, SAFETOCALL_MAX_TEXT_LENGTH);
  }
  const details: Record<string, unknown> = {};
  for (const key of ["error", "message", "detail"]) {
    const value = body[key];
    const cleaned = typeof value === "string" ? cleanText(value, SAFETOCALL_MAX_TEXT_LENGTH) : null;
    if (cleaned !== null) {
      details[key] = cleaned;
    }
  }
  const left = Object.keys(body).length - Object.keys(details).length;
  return left > 0 ? { ...details, fields_omitted: left } : details;
}

/**
 * Normalizes evidence links to `{label, what, url}` (`label === what`): `label` is read first, then
 * `what`. Labels are cleaned; a link that is not a well-formed https URL becomes null. Entries that
 * are not objects, and entries over the maximum, are left out and counted.
 *
 * @param raw - The evidence value from the API answer
 * @param omitted - Counts to update
 * @returns The evidence links, the number of entries left out and the number of links removed
 */
export function normalizeEvidence(
  raw: unknown,
  omitted: OmittedCounts = newOmittedCounts(),
): {
  evidence: { label: string | null; what: string | null; url: string | null }[];
  truncated: number;
  linksRemoved: number;
} {
  if ((raw ?? null) === null) {
    return { evidence: [], truncated: 0, linksRemoved: 0 };
  }
  let linksRemoved = 0;
  const readEntry: FieldReader = (item, counts) => {
    if (!isRecord(item)) {
      counts.invalid_values += 1;
      return null;
    }
    counts.fields += Object.keys(item).filter(
      key => !["label", "what", "url"].includes(key),
    ).length;
    const rawLabel = typeof item.label === "string" ? item.label : item.what;
    const label = typeof rawLabel === "string" ? cleanText(rawLabel, 100, counts) : null;
    const url = typeof item.url === "string" && EVIDENCE_URL_REGEX.test(item.url) ? item.url : null;
    linksRemoved += url === null ? 1 : 0;
    return { label, what: label, url };
  };
  const { items, left } = readList(raw, list(readEntry, SAFETOCALL_MAX_EVIDENCE), omitted);
  return {
    evidence: items as { label: string | null; what: string | null; url: string | null }[],
    truncated: left,
    linksRemoved,
  };
}

/**
 * Describes a server verdict that is not used. It never repeats a value that only looks like a real
 * verdict once invisible characters are removed.
 *
 * @param raw - The verdict as the server sent it
 * @returns A short, cleaned text
 */
function describeUnusedVerdict(raw: string): string {
  const cleaned = cleanText(raw, 40);
  if (
    cleaned === null ||
    (cleaned !== raw && (SAFETOCALL_VERDICTS as readonly string[]).includes(cleaned))
  ) {
    return "(unreadable: unexpected characters)";
  }
  return cleaned;
}

/**
 * Formats a SafeToCall answer for the agent. Only the fields listed in answerFields.ts are shown,
 * each checked by type or format; texts are cleaned and bounded. What is left out is always visible:
 * `<list>_omitted` next to a shortened list and the counts in `omitted`. Fails closed: the verdict is
 * null when the server value is not recognized (exact match, before any cleaning) or the answer is
 * malformed; the server value is then kept as `verdict_as_returned`.
 *
 * @param answer - The API answer
 * @param request - The request that produced it
 * @returns The formatted answer object
 */
export function formatAnswer(answer: unknown, request: SafeToCallRequest): Record<string, unknown> {
  const {
    verdict: rawVerdict,
    complete,
    evidence: rawEvidence,
    ...rest
  } = isRecord(answer) ? answer : ({} as Record<string, unknown>);
  const normalized = normalizeVerdict(rawVerdict);
  const malformed = malformedReason(answer, request);
  const verdict = malformed ? null : normalized.verdict;
  const unused = verdict === null ? (normalized.asReturned ?? normalized.verdict) : null;

  let verdictMeaning: string;
  if (verdict) {
    verdictMeaning = SAFETOCALL_VERDICT_MEANING[verdict];
  } else if (malformed) {
    verdictMeaning = `answer malformed (${malformed}); treated as no verdict`;
  } else {
    verdictMeaning = "verdict missing or not recognized; treated as no verdict";
  }
  if (complete !== undefined && complete !== true) {
    verdictMeaning += " The check was not finished (complete is not true): check again.";
  }

  const omitted = newOmittedCounts();
  const { evidence, truncated, linksRemoved } = normalizeEvidence(rawEvidence, omitted);
  const {
    reason = null,
    not_checked: notChecked = [],
    not_checked_omitted: notCheckedOmitted,
    ...facts
  } = object(ANSWER_FIELDS)(rest, omitted) as Record<string, unknown>;

  return {
    verdict,
    ...(unused !== null ? { verdict_as_returned: describeUnusedVerdict(unused) } : {}),
    ...(malformed ? { malformed } : {}),
    verdict_meaning: verdictMeaning,
    ...(complete !== undefined
      ? { complete: typeof complete === "boolean" ? complete : null }
      : {}),
    reason,
    request: { chain_id: request.chainId, address: request.address, days: request.days ?? null },
    not_checked: notChecked ?? [],
    ...(notCheckedOmitted !== undefined ? { not_checked_omitted: notCheckedOmitted } : {}),
    evidence,
    ...(truncated > 0 ? { evidence_truncated: truncated } : {}),
    ...(linksRemoved > 0 ? { evidence_links_removed: linksRemoved } : {}),
    ...facts,
    omitted,
  };
}
