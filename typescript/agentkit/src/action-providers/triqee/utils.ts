import { sanitizeOnchainMetadata } from "../../utils";
import {
  MAX_FIELD_LENGTH,
  MAX_RESPONSE_BYTES,
  MAX_ROUTE_ITEMS,
  MAX_SESSION_TOKEN_LENGTH,
  MAX_SHORT_FIELD_LENGTH,
  MAX_VENUES_ITEMS,
} from "./constants";

const SESSION_TOKEN_REGEX = /^[A-Za-z0-9._~+/-]+=*$/;

type JsonRecord = Record<string, unknown>;

/**
 * Checks whether a value is a plain JSON object record.
 *
 * @param value - Value to check.
 * @returns True if value is a non-null non-array object.
 */
function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates and normalizes a Triqee gateway URL, requiring HTTPS without credentials or query/hash.
 *
 * @param rawUrl - Candidate gateway base URL.
 * @returns Normalized HTTPS base URL with no trailing slash.
 */
export function validateGatewayUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid Triqee gateway URL: must be a valid https:// URL.");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("Invalid Triqee gateway URL: protocol must be https://.");
  }

  if (!parsed.hostname) {
    throw new Error("Invalid Triqee gateway URL: hostname is required.");
  }

  if (parsed.username || parsed.password) {
    throw new Error("Invalid Triqee gateway URL: embedded credentials are not allowed.");
  }

  if (parsed.search || parsed.hash) {
    throw new Error("Invalid Triqee gateway URL: query parameters and fragments are not allowed.");
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${normalizedPath}`;
}

/**
 * Validates and sanitizes an optional session token before sending in HTTP headers.
 *
 * @param token - Candidate session token value.
 * @returns Validated session token string or undefined if invalid.
 */
export function sanitizeSessionToken(token: unknown): string | undefined {
  if (typeof token !== "string") {
    return undefined;
  }

  const trimmed = token.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_SESSION_TOKEN_LENGTH ||
    !SESSION_TOKEN_REGEX.test(trimmed)
  ) {
    return undefined;
  }

  return trimmed;
}

/**
 * Sanitizes an error message so it cannot inject control/bidi characters or oversized text.
 *
 * @param error - Caught error value.
 * @returns Sanitized bounded error description.
 */
export function sanitizeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const sanitized = sanitizeOnchainMetadata(raw, MAX_FIELD_LENGTH);
  return sanitized || "Unknown error";
}

/**
 * Performs a hardened GET request with explicit timeout and disabled redirects.
 *
 * @param url - Request URL.
 * @param headers - Request headers.
 * @param timeoutMs - Request timeout in milliseconds.
 * @returns Fetch Response object.
 */
export async function fetchGateway(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<Response> {
  const response = await fetch(url, {
    method: "GET",
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new Error(`Redirects are not allowed (HTTP ${response.status}).`);
  }

  return response;
}

/**
 * Reads a response body as UTF-8 text while enforcing a strict maximum byte limit before full read.
 *
 * @param response - Fetch Response object.
 * @param maxBytes - Maximum allowed response body size in bytes.
 * @returns Decoded UTF-8 response body text.
 */
export async function readBoundedText(
  response: Response,
  maxBytes = MAX_RESPONSE_BYTES,
): Promise<string> {
  const contentLengthHeader = response.headers?.get("content-length");
  if (contentLengthHeader !== null && contentLengthHeader !== undefined) {
    const contentLength = Number(contentLengthHeader);
    if (!Number.isFinite(contentLength) || contentLength < 0 || contentLength > maxBytes) {
      await response.body?.cancel();
      throw new Error(`Response exceeded maximum allowed size of ${maxBytes} bytes.`);
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      let done = false;
      while (!done) {
        const result = await reader.read();
        done = result.done;
        if (result.value) {
          totalBytes += result.value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel();
            throw new Error(`Response exceeded maximum allowed size of ${maxBytes} bytes.`);
          }
          chunks.push(result.value);
        }
      }
    } finally {
      reader.releaseLock();
    }

    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }

    return new TextDecoder("utf-8").decode(combined);
  }

  if (typeof response.arrayBuffer === "function") {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      throw new Error(`Response exceeded maximum allowed size of ${maxBytes} bytes.`);
    }
    return new TextDecoder("utf-8").decode(buffer);
  }

  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new Error(`Response exceeded maximum allowed size of ${maxBytes} bytes.`);
  }
  return text;
}

/**
 * Reads and parses a JSON response body with strict size bounds.
 *
 * @param response - Fetch Response object.
 * @param maxBytes - Maximum allowed response body size in bytes.
 * @returns Parsed JSON value.
 */
export async function readBoundedJson(
  response: Response,
  maxBytes = MAX_RESPONSE_BYTES,
): Promise<unknown> {
  const text = await readBoundedText(response, maxBytes);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("Gateway returned invalid JSON.");
  }
}

/**
 * Picks and sanitizes allowlisted typed fields from an untrusted JSON object.
 *
 * @param source - Untrusted source record.
 * @param spec - Allowlisted field names grouped by expected type.
 * @param spec.strings - String fields with optional max length overrides.
 * @param spec.numbers - Finite numeric field names.
 * @param spec.booleans - Boolean field names.
 * @param spec.stringArrays - Bounded string-array field names.
 * @returns Sanitized record containing only allowlisted fields.
 */
function pickAllowedFields(
  source: JsonRecord,
  spec: {
    strings?: ReadonlyArray<readonly [string, number]>;
    numbers?: readonly string[];
    booleans?: readonly string[];
    stringArrays?: ReadonlyArray<readonly [string, number, number]>;
  },
): JsonRecord {
  const result: JsonRecord = {};

  if (spec.strings) {
    for (const [key, maxLen] of spec.strings) {
      const value = source[key];
      if (typeof value === "string") {
        result[key] = sanitizeOnchainMetadata(value, maxLen);
      }
    }
  }

  if (spec.numbers) {
    for (const key of spec.numbers) {
      const value = source[key];
      if (typeof value === "number" && Number.isFinite(value)) {
        result[key] = value;
      }
    }
  }

  if (spec.booleans) {
    for (const key of spec.booleans) {
      const value = source[key];
      if (typeof value === "boolean") {
        result[key] = value;
      }
    }
  }

  if (spec.stringArrays) {
    for (const [key, maxItems, maxItemLen] of spec.stringArrays) {
      const value = source[key];
      if (Array.isArray(value)) {
        result[key] = value
          .slice(0, maxItems)
          .filter((item): item is string => typeof item === "string")
          .map(item => sanitizeOnchainMetadata(item, maxItemLen));
      }
    }
  }

  return result;
}

/**
 * Sanitizes and allowlists a lead-lag divergence payload returned by the Triqee gateway.
 *
 * @param raw - Untrusted parsed JSON payload.
 * @returns Sanitized structured payload containing only allowlisted fields.
 */
export function sanitizeLeadLagResponse(raw: unknown): JsonRecord {
  if (!isRecord(raw)) {
    throw new Error("Gateway returned an unexpected lead-lag response format.");
  }

  const sanitized = pickAllowedFields(raw, {
    strings: [
      ["status", MAX_SHORT_FIELD_LENGTH],
      ["alpha_package", MAX_FIELD_LENGTH],
      ["timestamp_utc", MAX_SHORT_FIELD_LENGTH],
      ["timestamp", MAX_SHORT_FIELD_LENGTH],
      ["pair", MAX_SHORT_FIELD_LENGTH],
      ["signal", MAX_SHORT_FIELD_LENGTH],
      ["direction", MAX_SHORT_FIELD_LENGTH],
    ],
    numbers: ["spread_bps", "net_alpha_bps", "confidence", "latency_ms", "timestamp"],
  });

  if (isRecord(raw.data)) {
    sanitized.data = pickAllowedFields(raw.data, {
      strings: [
        ["pair", MAX_SHORT_FIELD_LENGTH],
        ["signal", MAX_SHORT_FIELD_LENGTH],
        ["direction", MAX_SHORT_FIELD_LENGTH],
        ["venue", MAX_SHORT_FIELD_LENGTH],
        ["status", MAX_SHORT_FIELD_LENGTH],
        ["timestamp_utc", MAX_SHORT_FIELD_LENGTH],
        ["timestamp", MAX_SHORT_FIELD_LENGTH],
      ],
      numbers: [
        "cex_price",
        "dex_price",
        "spread_bps",
        "net_alpha_bps",
        "eth_spread_bps",
        "net_eth_alpha_bps",
        "btc_spread_bps",
        "net_btc_alpha_bps",
        "cbbtc_spread_bps",
        "net_cbbtc_alpha_bps",
        "confidence",
        "latency_ms",
        "timestamp",
      ],
    });
  }

  return sanitized;
}

/**
 * Sanitizes and allowlists an RFC-402 payment challenge payload.
 *
 * @param raw - Untrusted parsed JSON challenge.
 * @returns Sanitized challenge fields.
 */
export function sanitizePaymentChallenge(raw: unknown): JsonRecord {
  if (!isRecord(raw)) {
    return {};
  }

  return pickAllowedFields(raw, {
    strings: [
      ["error", MAX_SHORT_FIELD_LENGTH],
      ["asset", MAX_SHORT_FIELD_LENGTH],
      ["currency", MAX_SHORT_FIELD_LENGTH],
      ["network", MAX_SHORT_FIELD_LENGTH],
      ["recipient", MAX_FIELD_LENGTH],
      ["pay_to", MAX_FIELD_LENGTH],
      ["expires_at", MAX_SHORT_FIELD_LENGTH],
      ["nonce", MAX_FIELD_LENGTH],
      ["payment_id", MAX_FIELD_LENGTH],
    ],
    numbers: ["price_usd", "amount", "chain_id"],
  });
}

/**
 * Sanitizes and allowlists a FlashFlow arbitrage simulation payload.
 *
 * @param raw - Untrusted parsed JSON payload.
 * @returns Sanitized simulation result fields.
 */
export function sanitizeSimulationResponse(raw: unknown): JsonRecord {
  if (!isRecord(raw)) {
    throw new Error("Gateway returned an unexpected simulation response format.");
  }

  return pickAllowedFields(raw, {
    strings: [
      ["status", MAX_SHORT_FIELD_LENGTH],
      ["corridor", MAX_SHORT_FIELD_LENGTH],
      ["pair", MAX_SHORT_FIELD_LENGTH],
      ["router_contract", MAX_FIELD_LENGTH],
      ["timestamp_utc", MAX_SHORT_FIELD_LENGTH],
      ["timestamp", MAX_SHORT_FIELD_LENGTH],
    ],
    numbers: [
      "tranche",
      "notional_usd",
      "estimated_profit_usd",
      "estimated_profit_bps",
      "net_profit_usd",
      "net_profit_bps",
      "spread_bps",
      "gas_estimate_usd",
      "slippage_bps",
      "timestamp",
    ],
    booleans: ["profitable", "revert_safe"],
    stringArrays: [
      ["route", MAX_ROUTE_ITEMS, MAX_SHORT_FIELD_LENGTH],
      ["venues", MAX_ROUTE_ITEMS, MAX_SHORT_FIELD_LENGTH],
    ],
  });
}

/**
 * Sanitizes and allowlists live B20 institutional carry venue entries returned by the gateway.
 *
 * @param raw - Untrusted parsed JSON payload from `/api/v1/router/venues`.
 * @param assetClassFilter - Asset class filter (`TREASURY`, `REPO`, `EQUITY`, or `ALL`).
 * @returns Sanitized response object containing filtered live venues/assets.
 */
export function sanitizeVenuesResponse(raw: unknown, assetClassFilter: string): JsonRecord {
  let rawItems: unknown;
  let metadata: JsonRecord = {};

  if (Array.isArray(raw)) {
    rawItems = raw;
  } else if (isRecord(raw)) {
    rawItems = raw.whitelisted_assets ?? raw.venues ?? raw.assets;
    metadata = pickAllowedFields(raw, {
      strings: [
        ["timestamp_utc", MAX_SHORT_FIELD_LENGTH],
        ["network", MAX_SHORT_FIELD_LENGTH],
        ["router_contract", MAX_FIELD_LENGTH],
      ],
    });
  }

  if (!Array.isArray(rawItems)) {
    throw new Error("Gateway returned an unexpected B20 venues response format.");
  }

  const sanitizedItems = rawItems
    .slice(0, MAX_VENUES_ITEMS)
    .filter(isRecord)
    .map(item =>
      pickAllowedFields(item, {
        strings: [
          ["asset_symbol", MAX_SHORT_FIELD_LENGTH],
          ["asset_name", MAX_FIELD_LENGTH],
          ["asset_class", MAX_SHORT_FIELD_LENGTH],
          ["venue", MAX_SHORT_FIELD_LENGTH],
          ["underlying_yield_apy", MAX_SHORT_FIELD_LENGTH],
          ["morpho_borrow_apy", MAX_SHORT_FIELD_LENGTH],
          ["compliance_standard", MAX_FIELD_LENGTH],
          ["flashflow_router", MAX_FIELD_LENGTH],
          ["settlement_sla", MAX_SHORT_FIELD_LENGTH],
          ["status", MAX_SHORT_FIELD_LENGTH],
        ],
        numbers: ["positive_carry_bps", "spread_bps", "tvl_usd", "liquidity_usd"],
        booleans: ["whitelisted"],
      }),
    );

  const normalizedFilter = assetClassFilter.toUpperCase();
  const filteredItems =
    normalizedFilter === "ALL"
      ? sanitizedItems
      : sanitizedItems.filter(
          item =>
            typeof item.asset_class === "string" &&
            item.asset_class.toUpperCase() === normalizedFilter,
        );

  return {
    ...metadata,
    whitelisted_assets: filteredItems,
  };
}
