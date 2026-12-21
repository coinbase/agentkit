import {
  SPEC72_API_KEY_HEADER,
  SPEC72_DEFAULT_TIMEOUT_MS,
  SPEC72_PAYMENT_HEADER,
} from "./constants";
import { Spec72PaymentRequired } from "./types";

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
      return { raw: sanitizeSecret(bodyText.slice(0, 1024), apiKey) };
    }
  }
  return { error: "Payment Required (HTTP 402)" };
}

/**
 * Execute a POST request against a Spec72 scanner endpoint with optional
 * prepaid API key (restricted to spec72.dev hosts by default) or x402 v2
 * PAYMENT-SIGNATURE header. Redirects are disabled to prevent cross-origin
 * credential forwarding, and all output surfaces are redacted.
 *
 * @param params - The request parameters
 * @param params.baseUrl - The Spec72 API base URL
 * @param params.endpoint - The scanner endpoint path to call
 * @param params.payload - The JSON request body
 * @param params.apiKey - Optional prepaid API key, sent only to trusted spec72.dev hosts unless overridden
 * @param params.paymentSignature - Optional signed x402 v2 payment payload sent as PAYMENT-SIGNATURE
 * @param params.timeoutMs - Optional request timeout in milliseconds
 * @param params.allowUnsafeCustomHostKey - When true, allows sending the API key to non-spec72.dev hosts (test-only)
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
  const {
    baseUrl,
    endpoint,
    payload,
    apiKey,
    paymentSignature,
    allowUnsafeCustomHostKey = false,
  } = params;

  const timeoutMs =
    typeof params.timeoutMs === "number" &&
    Number.isFinite(params.timeoutMs) &&
    params.timeoutMs > 0
      ? params.timeoutMs
      : SPEC72_DEFAULT_TIMEOUT_MS;

  const url = `${baseUrl.replace(/\/+$/, "")}${endpoint}`;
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

    const bodyText = await response.text();

    if (response.status === 402) {
      const payHeader =
        response.headers?.get?.("payment-required") ??
        response.headers?.get?.("PAYMENT-REQUIRED") ??
        null;
      const x402 = decodePaymentRequired(payHeader, bodyText, apiKey);
      const result: Spec72PaymentRequired = {
        status: 402,
        paymentRequired: true,
        endpoint,
        message:
          "Payment required (x402 v2). Sign the x402 payment payload and retry with paymentSignature, or configure SPEC72_API_KEY for prepaid credits.",
        x402,
      };
      return sanitizeSecret(JSON.stringify(result, null, 2), apiKey);
    }

    if (!response.ok) {
      const safeBody = sanitizeSecret(bodyText.slice(0, 400), apiKey);
      return `Error calling Spec72 ${endpoint}: HTTP ${response.status} ${safeBody}`.trim();
    }

    try {
      const parsed = JSON.parse(bodyText);
      return sanitizeSecret(JSON.stringify(parsed, null, 2), apiKey);
    } catch {
      return sanitizeSecret(bodyText, apiKey);
    }
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    return `Error calling Spec72 ${endpoint}: ${sanitizeSecret(msg, apiKey)}`;
  }
}
