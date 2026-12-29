import {
  VALID8_BASE_URL,
  VALID8_DROPPED_KEYS,
  VALID8_MAX_ARRAY_ITEMS,
  VALID8_MAX_BODY_CHARS,
  VALID8_MAX_DEPTH,
  VALID8_MAX_OBJECT_KEYS,
  VALID8_MAX_RESPONSE_CHARS,
  VALID8_MAX_STRING_CHARS,
  VALID8_REQUEST_TIMEOUT_MS,
  VALID8_USER_AGENT,
} from "./constants";

/**
 * Request options for a Valid8 HTTP call
 */
export interface Valid8FetchInit {
  method?: "GET" | "POST";
  body?: string;
}

/**
 * Structured result for a Valid8 HTTP call
 */
export interface Valid8FetchResult {
  status: number;
  ok: boolean;
  json: unknown;
  paymentRequired: Record<string, unknown> | null;
  error: string | null;
}

/**
 * Checks if a character code is a control, zero-width, or bidi character
 *
 * @param code - The character code to check
 * @returns True when the character must be removed
 */
const isUnsafeCode = (code: number): boolean =>
  code <= 0x1f ||
  (code >= 0x7f && code <= 0x9f) ||
  (code >= 0x200b && code <= 0x200f) ||
  (code >= 0x202a && code <= 0x202e) ||
  (code >= 0x2060 && code <= 0x2069) ||
  code === 0xfeff ||
  (code >= 0xfff9 && code <= 0xffff);

/**
 * Checks if a value is a plain object
 *
 * @param value - The value to check
 * @returns True when the value is a non-null object that is not an array
 */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Removes unsafe characters from a string and caps its length
 *
 * @param value - The untrusted string
 * @returns The cleaned and capped string
 */
const sanitizeString = (value: string): string => {
  let cleaned = "";
  for (let index = 0; index < value.length; index++) {
    if (!isUnsafeCode(value.charCodeAt(index))) {
      cleaned += value[index];
    }
    if (cleaned.length >= VALID8_MAX_STRING_CHARS) {
      break;
    }
  }
  return cleaned;
};

/**
 * Walks a value and removes unsafe keys, unsafe strings, and excess size
 *
 * @param value - The value to clean
 * @param depth - The current depth in the structure
 * @returns The cleaned value
 */
const sanitizeValue = (value: unknown, depth: number): unknown => {
  if (typeof value === "string") {
    return sanitizeString(value);
  }

  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return value;
  }

  if (Array.isArray(value)) {
    if (depth >= VALID8_MAX_DEPTH) {
      return "[max depth reached]";
    }

    return value.slice(0, VALID8_MAX_ARRAY_ITEMS).map(item => sanitizeValue(item, depth + 1));
  }

  if (isRecord(value)) {
    if (depth >= VALID8_MAX_DEPTH) {
      return "[max depth reached]";
    }

    const result = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).slice(0, VALID8_MAX_OBJECT_KEYS)) {
      if (VALID8_DROPPED_KEYS.includes(key.toLowerCase())) {
        continue;
      }

      result[sanitizeString(key)] = sanitizeValue(value[key], depth + 1);
    }
    return result;
  }

  return null;
};

/**
 * Sanitizes untrusted data from the network before it is shown to the agent
 *
 * @param value - The untrusted value
 * @returns The sanitized value
 */
export const sanitizeForAgent = (value: unknown): unknown => sanitizeValue(value, 0);

/**
 * Serializes a value as JSON, sanitizes it, and caps the output size
 *
 * @param value - The value to serialize
 * @returns A JSON string for the agent
 */
export const toAgentJson = (value: unknown): string => {
  const sanitized = sanitizeForAgent(value);
  const text = JSON.stringify(sanitized, null, 2) ?? "null";

  if (text.length > VALID8_MAX_RESPONSE_CHARS) {
    return JSON.stringify(
      {
        truncated: true,
        message: "Valid8 response exceeded the output limit",
        preview: text.slice(0, VALID8_MAX_RESPONSE_CHARS),
      },
      null,
      2,
    );
  }

  return text;
};

/**
 * Decodes the base64 PAYMENT-REQUIRED header from a response
 *
 * @param header - The raw header value
 * @returns The decoded object, or null when decoding fails
 */
export const decodePaymentRequired = (
  header: string | null | undefined,
): Record<string, unknown> | null => {
  if (!header) {
    return null;
  }

  try {
    const decoded: unknown = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    return isRecord(decoded) ? decoded : null;
  } catch {
    return null;
  }
};

/**
 * Reads the endpoint URL from a resource value
 *
 * @param resource - The resource value from a header or body
 * @returns The endpoint URL when present, or null
 */
const resourceToEndpoint = (resource: unknown): string | null => {
  if (typeof resource === "string") {
    return resource;
  }
  if (isRecord(resource) && typeof resource.url === "string") {
    return resource.url;
  }
  return null;
};

/**
 * Builds a structured result for a paid endpoint response
 *
 * @param status - The HTTP status code
 * @param body - The parsed response body
 * @param decodedHeader - The decoded PAYMENT-REQUIRED header
 * @returns A sanitized payment_required result
 */
export const summarizePaymentRequired = (
  status: number,
  body: unknown,
  decodedHeader: Record<string, unknown> | null,
): Record<string, unknown> => {
  const headerAccepts =
    decodedHeader && Array.isArray(decodedHeader.accepts) ? decodedHeader.accepts : null;
  const bodyAccepts = isRecord(body) && Array.isArray(body.accepts) ? body.accepts : null;
  const accepts = headerAccepts && headerAccepts.length > 0 ? headerAccepts : (bodyAccepts ?? []);

  const paymentOptions = accepts
    .filter(isRecord)
    .slice(0, VALID8_MAX_ARRAY_ITEMS)
    .map(option => ({
      scheme: option.scheme ?? null,
      network: option.network ?? null,
      asset: option.asset ?? null,
      amount: option.amount ?? option.maxAmountRequired ?? option.price ?? null,
      payTo: option.payTo ?? null,
    }));

  const endpoint =
    resourceToEndpoint(decodedHeader?.resource) ??
    resourceToEndpoint(isRecord(body) ? body.resource : null);

  const summary = {
    status: "payment_required",
    httpStatus: status,
    message:
      "This Valid8 endpoint is paid per call over x402 and this provider never pays. To obtain the result, the developer can register the Valid8 URL in x402ActionProvider registeredServices and call it with make_http_request and retry_http_request_with_x402.",
    endpoint,
    paymentOptions,
  };

  return sanitizeForAgent(summary) as Record<string, unknown>;
};

/**
 * Reads a response body with streaming while enforcing the body size cap
 *
 * @param response - The fetch response
 * @returns The body text, or null when the body exceeds the cap
 */
const readBodyWithCap = async (response: Response): Promise<string | null> => {
  const body = response.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = "";
    try {
      let chunk = await reader.read();
      while (!chunk.done) {
        const value = chunk.value;
        if (value) {
          bytes += value.byteLength;
          if (bytes > VALID8_MAX_BODY_CHARS) {
            await reader.cancel().catch(() => undefined);
            return null;
          }
          text += decoder.decode(value, { stream: true });
        }
        chunk = await reader.read();
      }
      text += decoder.decode();
      return text;
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore release errors
      }
    }
  }

  const text = await response.text();
  if (typeof text !== "string" || text.length > VALID8_MAX_BODY_CHARS) {
    return null;
  }
  return text;
};

/**
 * Performs a read-only JSON request against the Valid8 API
 *
 * @param path - The API path appended to the Valid8 base URL
 * @param init - Optional request method and body
 * @returns A structured result, or a structured error when the request fails
 */
export const fetchValid8Json = async (
  path: string,
  init?: Valid8FetchInit,
): Promise<Valid8FetchResult> => {
  const method = init?.method ?? "GET";
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": VALID8_USER_AGENT,
  };

  if (method === "POST") {
    headers["content-type"] = "application/json";
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VALID8_REQUEST_TIMEOUT_MS);

  const requestInit: RequestInit = {
    method,
    headers,
    redirect: "manual",
    signal: controller.signal,
  };

  if (init?.body !== undefined) {
    requestInit.body = init.body;
  }

  try {
    const response = await fetch(`${VALID8_BASE_URL}${path}`, requestInit);
    const status = typeof response.status === "number" ? response.status : 0;
    const ok = Boolean(response.ok);
    const headerValue = response.headers?.get?.("payment-required") ?? null;
    const paymentRequired = decodePaymentRequired(headerValue);
    const contentLengthHeader = response.headers?.get?.("content-length") ?? null;
    const contentLength = contentLengthHeader !== null ? Number(contentLengthHeader) : NaN;

    if (Number.isFinite(contentLength) && contentLength > VALID8_MAX_BODY_CHARS) {
      if (response.body) {
        try {
          await response.body.cancel();
        } catch {
          // Ignore cancel errors
        }
      }
      return { status, ok: false, json: null, paymentRequired, error: "response_too_large" };
    }

    const text = await readBodyWithCap(response);

    if (text === null) {
      return { status, ok: false, json: null, paymentRequired, error: "response_too_large" };
    }

    let json: unknown = null;
    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        return { status, ok: false, json: null, paymentRequired, error: "invalid_json" };
      }
    }

    return { status, ok, json, paymentRequired, error: null };
  } catch (error: unknown) {
    const isAbort =
      controller.signal.aborted ||
      (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"));
    return {
      status: 0,
      ok: false,
      json: null,
      paymentRequired: null,
      error: isAbort ? "timeout" : "network_error",
    };
  } finally {
    clearTimeout(timer);
  }
};
