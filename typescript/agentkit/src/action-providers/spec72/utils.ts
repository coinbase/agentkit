import { sanitizeOnchainMetadata } from "../../utils";
import {
  SPEC72_API_KEY_HEADER,
  SPEC72_DEFAULT_TIMEOUT_MS,
  SPEC72_PAYMENT_HEADER,
} from "./constants";
import { Spec72PaymentRequired } from "./types";

/** Maximum response body size (in bytes) accepted from a Spec72 endpoint. */
export const SPEC72_MAX_RESPONSE_BYTES = 65_536;
/** Maximum length of any single string kept from a Spec72 response. */
const SPEC72_MAX_RESPONSE_STRING_LENGTH = 2_000;
/** Maximum number of items kept from any array in a Spec72 response. */
const SPEC72_MAX_RESPONSE_ARRAY_ITEMS = 100;
/** Maximum nesting depth kept from a Spec72 response. */
const SPEC72_MAX_RESPONSE_DEPTH = 8;

/**
 * Top-level response fields forwarded to the agent, per scanner endpoint:
 * the union of the live MCP tools/list outputSchema properties (check_id, advisory_only,
 * attestation_doc, ...) and the public Spec72 OpenAPI 200 response schemas, plus
 * recommended_action. Any other top-level field is dropped before the response reaches
 * the LLM context.
 */
export const SPEC72_RESPONSE_FIELDS: Record<string, readonly string[]> = {
  "/api/a2a/pay-guard": [
    "check_id",
    "decision",
    "reasons",
    "checked_at",
    "ofac",
    "disclaimer",
    "advisory_only",
    "receipt",
    "mode",
    "verdict",
    "score",
    "findings",
    "attestation",
    "endpoint",
    "recommended_action",
  ],
  "/api/a2a/tx-check": [
    "check_id",
    "product",
    "score",
    "verdict",
    "decoded",
    "findings",
    "simulation",
    "attestation",
    "attestation_doc",
    "recommended_action",
  ],
  "/api/a2a/address-risk": [
    "check_id",
    "product",
    "score",
    "verdict",
    "type",
    "ofac",
    "lists",
    "erc8004",
    "findings",
    "attestation",
    "attestation_doc",
    "recommended_action",
  ],
  "/api/a2a/token-risk": [
    "check_id",
    "product",
    "score",
    "verdict",
    "recommended_action",
    "findings",
    "simulation",
    "tier",
    "price_usdc",
    "attestation",
    "attestation_doc",
  ],
  "/api/a2a/prompt-firewall": [
    "check_id",
    "product",
    "score",
    "verdict",
    "recommended_action",
    "findings",
    "tier",
    "price_usdc",
    "attestation",
    "attestation_doc",
  ],
};

/** Fields kept from a decoded x402 v2 PaymentRequired object. */
const X402_PAYMENT_REQUIRED_FIELDS: readonly string[] = [
  "x402Version",
  "error",
  "resource",
  "accepts",
  "extensions",
];

/**
 * Returns true if the value contains C0/C1 control characters (including CR, LF, NUL, and DEL)
 * or the Unicode line/paragraph separators U+2028 and U+2029.
 *
 * @param value - The string to inspect
 * @returns True if a control character is present
 */
export function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

/** Hosts allowed as Spec72 baseUrl. The provider only calls https://spec72.dev. */
export const SPEC72_ALLOWED_BASE_HOSTS: readonly string[] = ["spec72.dev"];

/**
 * Normalizes a Spec72 base URL and enforces https:// on the pinned host spec72.dev.
 *
 * @param rawUrl - The configured base URL
 * @returns The base URL without trailing slashes
 * @throws If the URL is invalid, does not use https://, embeds credentials, uses a
 *   non-default port, or its host is not exactly spec72.dev
 */
export function normalizeSpec72BaseUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Spec72 baseUrl must be a valid https:// URL.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Spec72 baseUrl must use the https:// scheme.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Spec72 baseUrl must not embed credentials.");
  }
  if (!SPEC72_ALLOWED_BASE_HOSTS.includes(parsed.hostname.toLowerCase())) {
    throw new Error("Spec72 baseUrl host must be spec72.dev.");
  }
  if (parsed.port !== "") {
    throw new Error("Spec72 baseUrl must not use a non-default port.");
  }
  return rawUrl.trim().replace(/\/+$/, "");
}

/**
 * Returns true only for https://spec72.dev and https://*.spec72.dev.
 *
 * @param rawUrl - The URL to inspect
 * @returns True if the URL uses https and its host is spec72.dev or a subdomain of it
 */
export function isTrustedSpec72Url(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return host === "spec72.dev" || host.endsWith(".spec72.dev");
  } catch {
    return false;
  }
}

/**
 * Redact API key or Spec72 credential patterns from any output string.
 *
 * @param text - The text to redact
 * @param apiKey - Optional API key whose literal value is also redacted
 * @returns The text with secret values replaced by [REDACTED]
 */
export function sanitizeSecret(text: string, apiKey?: string): string {
  let out = text;
  if (apiKey && apiKey.length >= 4) {
    out = out.split(apiKey).join("[REDACTED]");
  }
  return out.replace(/s72_(?:live|test)_[A-Za-z0-9_-]{8,}/g, "[REDACTED]");
}

/** Line and paragraph separators that JSON allows raw inside strings. */
const LINE_SEPARATOR_REGEX = /[\u2028\u2029]/g;

/**
 * Sanitizes one untrusted string: redacts secrets, removes control, format, bidi,
 * and line/paragraph separator characters (U+2028, U+2029), and bounds the length.
 *
 * @param value - The raw string
 * @param apiKey - Optional API key to redact
 * @param maxLength - Maximum length of the sanitized string
 * @returns The sanitized string
 */
function sanitizeResponseString(
  value: string,
  apiKey: string | undefined,
  maxLength: number,
): string {
  const redacted = sanitizeSecret(value, apiKey);
  const cleaned = sanitizeOnchainMetadata(redacted, redacted.length).replace(
    LINE_SEPARATOR_REGEX,
    "",
  );
  // Removing invisible characters can join the parts of a secret; redact again before truncating.
  return sanitizeOnchainMetadata(sanitizeSecret(cleaned, apiKey), maxLength).replace(
    LINE_SEPARATOR_REGEX,
    "",
  );
}

/**
 * Converts any thrown value into a sanitized message, even if reading or converting it throws.
 *
 * @param error - The thrown value
 * @param apiKey - Optional API key to redact
 * @returns The sanitized error message
 */
export function sanitizeSpec72Error(error: unknown, apiKey?: string): string {
  let message: string;
  try {
    let raw: unknown;
    if (error instanceof Error) {
      raw = error.message;
    } else if (
      error !== null &&
      typeof error === "object" &&
      typeof (error as { message?: unknown }).message === "string"
    ) {
      raw = (error as { message: string }).message;
    } else {
      raw = String(error);
    }
    message = typeof raw === "string" ? raw : String(raw);
  } catch {
    message = "Unknown error";
  }
  return sanitizeResponseString(message, apiKey, SPEC72_MAX_RESPONSE_STRING_LENGTH);
}

/**
 * Builds a sanitized error string returned to the agent.
 *
 * @param endpoint - The scanner endpoint path
 * @param detail - The error detail
 * @param apiKey - Optional API key to redact
 * @returns The sanitized error
 */
function spec72ErrorMessage(endpoint: string, detail: string, apiKey?: string): string {
  const safeEndpoint = sanitizeResponseString(
    String(endpoint),
    apiKey,
    SPEC72_MAX_RESPONSE_STRING_LENGTH,
  );
  const safeDetail = sanitizeResponseString(detail, apiKey, SPEC72_MAX_RESPONSE_STRING_LENGTH);
  return sanitizeResponseString(
    `Error calling Spec72 ${safeEndpoint}: ${safeDetail}`,
    apiKey,
    SPEC72_MAX_RESPONSE_STRING_LENGTH * 2 + 32,
  );
}

/**
 * Formats a thrown error as a sanitized error string returned to the agent.
 *
 * @param endpoint - The scanner endpoint path
 * @param error - The thrown value
 * @param apiKey - Optional API key to redact
 * @returns The sanitized error
 */
export function formatSpec72Error(endpoint: string, error: unknown, apiKey?: string): string {
  return spec72ErrorMessage(endpoint, sanitizeSpec72Error(error, apiKey), apiKey);
}

/**
 * Nested response fields kept per top-level field, taken from the public Spec72 OpenAPI
 * 200 response schemas (properties and examples). Nested objects whose schema is not
 * described there (receipt, endpoint, decoded, ofac, lists, erc8004, simulation,
 * attestation_doc, and reasons[] items) keep their keys, but every nested string and key
 * is sanitized and the depth is capped.
 */
const FINDING_FIELDS: readonly string[] = [
  "id",
  "severity",
  "title",
  "detail",
  "description",
  "message",
  "category",
  "evidence",
  "line",
  "span",
  "recommendation",
];
const ATTESTATION_FIELDS: readonly string[] = [
  "scheme",
  "issuer",
  "product",
  "ruleset",
  "check_id",
  "input_sha256",
  "findings_sha256",
  "verdict",
  "score",
  "issued_at",
  "type",
  "properties",
  "signature",
];
const SPEC72_NESTED_FIELDS: Record<string, readonly string[]> = {
  findings: FINDING_FIELDS,
  attestation: ATTESTATION_FIELDS,
};

/**
 * Keeps only the allowlisted keys of a nested object (or of each object in an array).
 *
 * @param value - The nested value
 * @param allowed - The allowed keys
 * @returns The filtered value
 */
function filterNestedFields(value: unknown, allowed: readonly string[]): unknown {
  if (Array.isArray(value)) {
    return value.map(item => filterNestedFields(item, allowed));
  }
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(source, key)) out[key] = source[key];
    }
    return out;
  }
  return value;
}

/**
 * Recursively sanitizes an untrusted JSON value before it is returned to the agent:
 * strings (and object keys) are sanitized with a bounded length, arrays are capped,
 * and nesting deeper than the limit is dropped.
 *
 * @param value - The parsed JSON value
 * @param apiKey - Optional API key to redact from string values
 * @param depth - Current nesting depth
 * @returns The sanitized value
 */
export function sanitizeResponseValue(value: unknown, apiKey?: string, depth = 0): unknown {
  if (depth > SPEC72_MAX_RESPONSE_DEPTH) return "[truncated: max depth exceeded]";
  if (typeof value === "string") {
    return sanitizeResponseString(value, apiKey, SPEC72_MAX_RESPONSE_STRING_LENGTH);
  }
  if (Array.isArray(value)) {
    const items = value
      .slice(0, SPEC72_MAX_RESPONSE_ARRAY_ITEMS)
      .map(item => sanitizeResponseValue(item, apiKey, depth + 1));
    if (value.length > SPEC72_MAX_RESPONSE_ARRAY_ITEMS) {
      items.push(`[truncated: ${value.length - SPEC72_MAX_RESPONSE_ARRAY_ITEMS} more items]`);
    }
    return items;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const safeKey = sanitizeResponseString(key, apiKey, 128);
      if (
        !safeKey ||
        safeKey === "__proto__" ||
        safeKey === "constructor" ||
        safeKey === "prototype"
      ) {
        continue;
      }
      out[safeKey] = sanitizeResponseValue(child, apiKey, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * Keeps only the allowlisted top-level fields of a Spec72 scanner response and
 * sanitizes every remaining value.
 *
 * @param parsed - The parsed JSON response body
 * @param endpoint - The scanner endpoint path that produced the response
 * @param apiKey - Optional API key to redact from string values
 * @returns The allowlisted and sanitized response
 */
export function filterSpec72Response(parsed: unknown, endpoint: string, apiKey?: string): unknown {
  const allowed = SPEC72_RESPONSE_FIELDS[endpoint];
  if (!allowed || parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return sanitizeResponseValue(parsed, apiKey);
  }
  const source = parsed as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const field of allowed) {
    if (Object.prototype.hasOwnProperty.call(source, field)) {
      const nested = SPEC72_NESTED_FIELDS[field];
      const value = nested ? filterNestedFields(source[field], nested) : source[field];
      out[field] = sanitizeResponseValue(value, apiKey, 1);
    }
  }
  return out;
}

/**
 * Keeps only the known top-level fields of decoded x402 payment terms and sanitizes them.
 *
 * @param terms - The decoded payment terms
 * @param apiKey - Optional API key to redact from string values
 * @returns The filtered and sanitized payment terms
 */
function filterPaymentTerms(terms: unknown, apiKey?: string): unknown {
  if (terms === null || typeof terms !== "object" || Array.isArray(terms)) {
    return sanitizeResponseValue(terms, apiKey);
  }
  const source = terms as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(source, "raw")) {
    return { raw: sanitizeResponseValue(source.raw, apiKey, 1) };
  }
  const out: Record<string, unknown> = {};
  for (const field of X402_PAYMENT_REQUIRED_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(source, field)) {
      out[field] = sanitizeResponseValue(source[field], apiKey, 1);
    }
  }
  return out;
}

/**
 * Decode an x402 v2 PAYMENT-REQUIRED header (base64 JSON) or response body,
 * redacting any echoed secret values.
 *
 * @param headerValue - The PAYMENT-REQUIRED response header value, or null if absent
 * @param bodyText - The raw HTTP 402 response body
 * @param apiKey - Optional API key to redact from the decoded terms
 * @returns The decoded payment terms, or a fallback object when decoding fails
 */
export function decodePaymentRequired(
  headerValue: string | null,
  bodyText: string,
  apiKey?: string,
): unknown {
  if (headerValue) {
    try {
      const decoded = Buffer.from(headerValue.trim(), "base64").toString("utf8");
      return JSON.parse(sanitizeSecret(decoded, apiKey));
    } catch {
      // fall back to JSON body
    }
  }
  if (bodyText) {
    try {
      return JSON.parse(sanitizeSecret(bodyText, apiKey));
    } catch {
      return { raw: sanitizeResponseString(bodyText, apiKey, 1024) };
    }
  }
  return { error: "Payment Required (HTTP 402)" };
}

/**
 * Reads a response body as text, refusing bodies larger than the byte cap.
 *
 * @param response - The fetch response
 * @returns The body text, or null if it exceeds SPEC72_MAX_RESPONSE_BYTES
 */
async function readCappedBody(response: Response): Promise<string | null> {
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > SPEC72_MAX_RESPONSE_BYTES) return null;

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > SPEC72_MAX_RESPONSE_BYTES) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
    }
    return Buffer.concat(chunks.map(chunk => Buffer.from(chunk))).toString("utf8");
  }

  const text = await response.text();
  return Buffer.byteLength(text, "utf8") > SPEC72_MAX_RESPONSE_BYTES ? null : text;
}

/**
 * Execute a POST request against a Spec72 scanner endpoint with optional
 * prepaid API key (sent only to https://spec72.dev) or x402 v2
 * PAYMENT-SIGNATURE header. The base URL must use https://, redirects are
 * disabled to prevent cross-origin credential forwarding, responses are size-capped,
 * allowlisted (top level, and nested findings/attestation), and sanitized, and all
 * output surfaces are redacted.
 *
 * @param params - The request parameters
 * @param params.baseUrl - The Spec72 API base URL (must be https://spec72.dev)
 * @param params.endpoint - The scanner endpoint path to call
 * @param params.payload - The JSON request body
 * @param params.apiKey - Optional prepaid API key, sent only to https://spec72.dev
 * @param params.paymentSignature - Optional signed x402 v2 payment payload sent as PAYMENT-SIGNATURE
 * @param params.timeoutMs - Optional request timeout in milliseconds
 * @param params.allowUnsafeCustomHostKey - Legacy option; does not enable custom hosts because baseUrl is pinned to https://spec72.dev
 * @returns The redacted response text, structured 402 payment terms, or an error message
 */
export async function postSpec72Endpoint(params: {
  baseUrl: string;
  endpoint: string;
  payload: Record<string, unknown>;
  apiKey?: string;
  paymentSignature?: string;
  timeoutMs?: number;
  allowUnsafeCustomHostKey?: boolean;
}): Promise<string> {
  try {
    return await executeSpec72Request(params);
  } catch (error: unknown) {
    try {
      return formatSpec72Error(params.endpoint, error, params.apiKey);
    } catch {
      return sanitizeResponseString("Error calling Spec72: unknown error", undefined, 128);
    }
  }
}

/**
 * Executes a Spec72 request with sanitized output on its normal return paths.
 *
 * @param params - The request parameters
 * @param params.baseUrl - The Spec72 API base URL
 * @param params.endpoint - The scanner endpoint path
 * @param params.payload - The JSON request body
 * @param params.apiKey - Optional prepaid API key
 * @param params.paymentSignature - Optional signed x402 v2 payment payload
 * @param params.timeoutMs - Optional request timeout in milliseconds
 * @param params.allowUnsafeCustomHostKey - Legacy option; does not enable custom hosts
 * @returns The sanitized response or error message
 */
async function executeSpec72Request(params: {
  baseUrl: string;
  endpoint: string;
  payload: Record<string, unknown>;
  apiKey?: string;
  paymentSignature?: string;
  timeoutMs?: number;
  allowUnsafeCustomHostKey?: boolean;
}): Promise<string> {
  const { endpoint, payload, apiKey, paymentSignature, allowUnsafeCustomHostKey = false } = params;

  let baseUrl: string;
  try {
    baseUrl = normalizeSpec72BaseUrl(params.baseUrl);
  } catch (error: unknown) {
    return formatSpec72Error(endpoint, error, apiKey);
  }

  if (paymentSignature !== undefined && hasControlCharacters(paymentSignature)) {
    return spec72ErrorMessage(
      endpoint,
      "paymentSignature contains newline or control characters.",
      apiKey,
    );
  }

  const timeoutMs =
    typeof params.timeoutMs === "number" &&
    Number.isFinite(params.timeoutMs) &&
    params.timeoutMs > 0
      ? params.timeoutMs
      : SPEC72_DEFAULT_TIMEOUT_MS;

  const url = `${baseUrl}${endpoint}`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };

  if (apiKey && (isTrustedSpec72Url(url) || allowUnsafeCustomHostKey)) {
    headers[SPEC72_API_KEY_HEADER] = apiKey;
  }
  if (paymentSignature) {
    headers[SPEC72_PAYMENT_HEADER] = paymentSignature;
  }

  try {
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });

    const bodyText = await readCappedBody(response);
    if (bodyText === null) {
      return spec72ErrorMessage(
        endpoint,
        `response exceeded ${SPEC72_MAX_RESPONSE_BYTES} bytes and was discarded.`,
        apiKey,
      );
    }

    if (response.status === 402) {
      const payHeader =
        response.headers?.get?.("payment-required") ??
        response.headers?.get?.("PAYMENT-REQUIRED") ??
        null;
      const x402 = filterPaymentTerms(decodePaymentRequired(payHeader, bodyText, apiKey), apiKey);
      const result: Spec72PaymentRequired = {
        status: 402,
        paymentRequired: true,
        endpoint: sanitizeResponseString(endpoint, apiKey, SPEC72_MAX_RESPONSE_STRING_LENGTH),
        message: sanitizeResponseString(
          "Payment required (x402 v2). Sign the x402 payment payload and retry with paymentSignature, or configure SPEC72_API_KEY for prepaid credits.",
          apiKey,
          SPEC72_MAX_RESPONSE_STRING_LENGTH,
        ),
        x402,
      };
      return JSON.stringify(result, null, 2);
    }

    if (!response.ok) {
      const safeBody = sanitizeResponseString(sanitizeSecret(bodyText, apiKey), apiKey, 400);
      return spec72ErrorMessage(endpoint, `HTTP ${response.status} ${safeBody}`, apiKey);
    }

    try {
      const parsed = JSON.parse(bodyText);
      return JSON.stringify(filterSpec72Response(parsed, endpoint, apiKey), null, 2);
    } catch {
      return spec72ErrorMessage(endpoint, "response was not valid JSON.", apiKey);
    }
  } catch (error: unknown) {
    return formatSpec72Error(endpoint, error, apiKey);
  }
}
