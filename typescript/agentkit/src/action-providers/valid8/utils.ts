import {
  VALID8_BASE_URL,
  VALID8_MAX_ARRAY_ITEMS,
  VALID8_MAX_BODY_CHARS,
  VALID8_MAX_RESPONSE_CHARS,
  VALID8_REQUEST_TIMEOUT_MS,
  VALID8_USER_AGENT,
} from "./constants";
import { asAssetValue, asCaip2, asDecimal, asUrl } from "./fields";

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
 * Checks if a value is a non-null object that is not an array
 *
 * @param value - The value to check
 * @returns True when the value is a record
 */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Reads an own property from a record and ignores inherited keys
 *
 * @param record - The record to read
 * @param key - The property name
 * @returns The own value, or undefined
 */
export const ownValue = (record: Record<string, unknown>, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;

/**
 * Serializes a mapped result for the agent and replaces oversized output with a small local error
 *
 * @param value - The already mapped value
 * @returns A JSON string for the agent
 */
export const toAgentJson = (value: unknown): string => {
  const text = JSON.stringify(value, null, 2) ?? "null";

  if (text.length > VALID8_MAX_RESPONSE_CHARS) {
    return JSON.stringify(
      {
        status: "error",
        error: "output_too_large",
        message: "The Valid8 result exceeded the output limit.",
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
  if (isRecord(resource)) {
    const url = ownValue(resource, "url");
    if (typeof url === "string") {
      return url;
    }
  }
  return null;
};

/**
 * Builds a structured result for a paid endpoint response with validated fields only
 *
 * @param status - The HTTP status code
 * @param body - The parsed response body
 * @param decodedHeader - The decoded PAYMENT-REQUIRED header
 * @returns A mapped payment_required result
 */
export const summarizePaymentRequired = (
  status: number,
  body: unknown,
  decodedHeader: Record<string, unknown> | null,
): Record<string, unknown> => {
  const headerAccepts =
    decodedHeader && Array.isArray(ownValue(decodedHeader, "accepts"))
      ? (ownValue(decodedHeader, "accepts") as unknown[])
      : null;
  const bodyAccepts =
    isRecord(body) && Array.isArray(ownValue(body, "accepts"))
      ? (ownValue(body, "accepts") as unknown[])
      : null;
  const accepts = headerAccepts && headerAccepts.length > 0 ? headerAccepts : (bodyAccepts ?? []);

  const paymentOptions: Record<string, unknown>[] = [];
  for (const rawOption of accepts) {
    if (paymentOptions.length >= VALID8_MAX_ARRAY_ITEMS) {
      break;
    }
    if (!isRecord(rawOption)) {
      continue;
    }
    const scheme = ownValue(rawOption, "scheme") === "exact" ? "exact" : undefined;
    const network = asCaip2(ownValue(rawOption, "network"));
    const asset = asAssetValue(ownValue(rawOption, "asset"));
    const payTo = asAssetValue(ownValue(rawOption, "payTo"));
    let amount: string | undefined;
    for (const key of ["amount", "maxAmountRequired", "price"]) {
      const candidate = asDecimal(ownValue(rawOption, key));
      if (candidate !== undefined) {
        amount = candidate;
        break;
      }
    }
    if (
      scheme === undefined ||
      network === undefined ||
      asset === undefined ||
      amount === undefined ||
      payTo === undefined
    ) {
      continue;
    }
    paymentOptions.push({ scheme, network, asset, amount, payTo });
  }

  const headerResource = decodedHeader ? ownValue(decodedHeader, "resource") : undefined;
  const bodyResource = isRecord(body) ? ownValue(body, "resource") : undefined;
  const endpoint =
    asUrl(resourceToEndpoint(headerResource), true) ??
    asUrl(resourceToEndpoint(bodyResource), true);

  return {
    status: "payment_required",
    httpStatus: status,
    message:
      "This Valid8 endpoint is paid per call over x402 and this provider never pays. To obtain the result, the developer can register the Valid8 URL in x402ActionProvider registeredServices and call it with make_http_request and retry_http_request_with_x402.",
    endpoint: endpoint ?? null,
    paymentOptions,
  };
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

/**
 * Converts a request failure code into a structured agent result
 *
 * @param error - The failure code from the fetch helper
 * @returns A structured error result with a local message
 */
export const fetchErrorToAgent = (error: string): Record<string, unknown> => {
  if (error === "timeout") {
    return { status: "timeout", message: "The Valid8 request timed out." };
  }

  if (error === "network_error") {
    return {
      status: "network_error",
      message: "Could not reach Valid8. Check network access and try again.",
    };
  }

  if (error === "response_too_large") {
    return {
      status: "error",
      error: "response_too_large",
      message: "The Valid8 response exceeded the input limit.",
    };
  }

  if (error === "invalid_json") {
    return {
      status: "error",
      error: "invalid_json",
      message: "The Valid8 response was not valid JSON.",
    };
  }

  return { status: "error", error, message: "The Valid8 request failed." };
};

/**
 * Converts a non-success HTTP status into a structured agent result with a local message
 *
 * @param status - The HTTP status code
 * @returns A structured error result
 */
export const httpStatusToAgent = (status: number): Record<string, unknown> => {
  if (status === 400 || status === 422) {
    return {
      status: "invalid_input",
      httpStatus: status,
      message: "Valid8 rejected the request inputs.",
    };
  }

  if (status === 429) {
    return {
      status: "rate_limited",
      httpStatus: 429,
      message: "Valid8 rate limit reached. Wait and try again.",
    };
  }

  if (status >= 300 && status < 400) {
    return {
      status: "error",
      error: "redirect_not_followed",
      httpStatus: status,
      message: "Valid8 returned a redirect and this provider does not follow redirects.",
    };
  }

  return {
    status: "error",
    httpStatus: status,
    message: "Valid8 returned an HTTP error.",
  };
};

/**
 * Builds the local result for an unexpected Valid8 response
 *
 * @param httpStatus - The HTTP status code
 * @returns A structured error result with a local message
 */
export const unexpectedResponse = (httpStatus = 200): Record<string, unknown> => ({
  status: "error",
  error: "unexpected_response",
  httpStatus,
  message: "Valid8 returned an unexpected response.",
});

/**
 * Builds a local error result with a fixed message
 *
 * @param error - The local error code
 * @param message - The local message
 * @returns A structured error result
 */
export const localError = (error: string, message: string): Record<string, unknown> => ({
  status: "error",
  error,
  message,
});

/**
 * Builds the constant result used when an action fails without a typed error
 *
 * @returns A structured error result with a local message
 */
export const localActionError = (): Record<string, unknown> => ({
  status: "error",
  error: "action_failed",
  message: "The Valid8 action failed.",
});
