import { sanitizeOnchainMetadata } from "../../utils";

/**
 * Julie API constants. constants.ts re-exports these for the usual AgentKit
 * provider layout.
 */
export const JULIE_BASE_URL = "https://juliesecuritynetwork.com";
export const JULIE_AUDIT_PATH = "/api/audit";
export const JULIE_QUARANTINE_COUNT_PATH = "/api/quarantine/count";
/** 10 free checks per UTC day per caller, then $0.01 via x402 (Base USDC). */
export const JULIE_FREE_CHECKS_PER_DAY = 10;
export const JULIE_PRICE_USD = "0.01";
export const JULIE_REQUEST_TIMEOUT_MS = 15_000;
/** Hard cap on API response size accepted before parsing (fail-closed). */
export const JULIE_MAX_RESPONSE_CHARS = 65_536;
const MAX_STRING_CHARS = 500;
const MAX_ARRAY_ITEMS = 20;
const MAX_MAP_KEYS = 40;

export const EVM_ADDRESS_REGEX = /^0x[0-9a-fA-F]{40}$/;
export const SOLANA_ADDRESS_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const CHAIN_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * Minimal fetch signature so tests (and embedders) can inject a mock.
 * Compatible with the global `fetch` in Node 22+.
 */
export type JulieFetchFn = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    redirect?: "error" | "manual" | "follow";
  },
) => Promise<{
  status: number;
  text: () => Promise<string>;
}>;

export interface JulieClientConfig {
  /** Override the API base URL (https only; defaults to https://juliesecuritynetwork.com). */
  baseUrl?: string;
  /** Inject a fetch implementation (defaults to the global fetch). */
  fetchFn?: JulieFetchFn;
  /** Per-request timeout in milliseconds. */
  timeoutMs?: number;
}

export interface AuditArgs {
  contract: string;
  chain?: string;
}

/**
 * Julie provider helper.
 *
 * @param config - Input value.
 * @returns Result value.
 */
function resolveConfig(config: JulieClientConfig): Required<JulieClientConfig> {
  return {
    baseUrl: (config.baseUrl ?? JULIE_BASE_URL).replace(/\/+$/, ""),
    fetchFn: config.fetchFn ?? (globalThis.fetch as unknown as JulieFetchFn),
    timeoutMs: config.timeoutMs ?? JULIE_REQUEST_TIMEOUT_MS,
  };
}

/**
 * Require an https base URL with no embedded credentials.
 *
 * @param baseUrl - Input value.
 * @returns Result value.
 */
function validateBaseUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

interface Allowlist {
  [key: string]: Allowlist | true;
}

/** Structured verdict fields returned to the agent; everything else is dropped. */
const AUDIT_ALLOWLIST: Allowlist = {
  address: true,
  chain: true,
  score: true,
  verdict: true,
  evidence: true,
  confidence: true,
  source: true,
  quarantined: true,
  honeypot: true,
  is_honeypot: true,
  isHoneypot: true,
  risk: true,
  risk_level: true,
  technical_risk: true,
  technical_risk_label: true,
  certification_status: true,
  certification_label: true,
  risk_explanation: true,
  methodology_url: true,
  billing: true,
  free_checks_remaining_today: true,
  quota_message: true,
  upgrade: true,
  deep_scan: {
    technical_points: true,
    is_contract: true,
    code_size: true,
    proxy_impl: true,
    owner: true,
    paused: true,
    source_verified: true,
    checked_at: true,
  },
  arena: {
    track: true,
    ticket_awarded: true,
    eligible: true,
    tickets: true,
    reason: true,
  },
  signed_verdict: {
    alg: true,
    signature: true,
    key_url: true,
    canonical: true,
    verdict: {
      address: true,
      chain: true,
      verdict: true,
      score: true,
      technical_risk: true,
      certification_status: true,
      quarantined: true,
      issuer: true,
      signed_at: true,
    },
  },
};

const QUARANTINE_ALLOWLIST: Allowlist = {
  count: true,
  quarantined_count: true,
  total: true,
  total_in_registry: true,
  status: true,
  last_updated: true,
  chains_monitored: true,
  scanner_chains: true,
  quarantine_policy: true,
  quarantine_board: true,
  // Numeric per-chain map, handled specially in sanitizeAllowlisted.
  breakdown: true,
};

const PAYMENT_ALLOWLIST: Allowlist = {
  x402Version: true,
  error: true,
  accepts: true,
};
const PAYMENT_ACCEPT_KEYS = [
  "scheme",
  "network",
  "asset",
  "amount",
  "maxAmountRequired",
  "payTo",
  "resource",
  "description",
  "mimeType",
  "maxTimeoutSeconds",
];

/**
 * Sanitize one allowlisted value: strings go through
 * sanitizeOnchainMetadata with a length cap, arrays/maps are size-capped,
 * nested objects keep only allowlisted keys, other types pass only if
 * number/boolean/null.
 *
 * @param value - Input value.
 * @param spec - Input value.
 * @returns Result value.
 */
function sanitizeValue(value: unknown, spec: Allowlist | true): unknown {
  if (typeof value === "string") {
    return sanitizeOnchainMetadata(value, MAX_STRING_CHARS);
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_ITEMS).map(item => sanitizeValue(item, true));
  }
  if (typeof value === "object") {
    if (spec === true) {
      // Numeric map (e.g. per-chain breakdown): keep capped sanitized keys
      // with numeric values only; drop anything else.
      const out: Record<string, number> = {};
      for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(
        0,
        MAX_MAP_KEYS,
      )) {
        if (typeof entry === "number") {
          out[sanitizeOnchainMetadata(key, 64)] = entry;
        }
      }
      return out;
    }
    return sanitizeAllowlisted(value as Record<string, unknown>, spec);
  }
  return undefined;
}

/**
 * Julie provider helper.
 *
 * @param record - Input value.
 * @param allowlist - Input value.
 * @returns Result value.
 */
function sanitizeAllowlisted(
  record: Record<string, unknown>,
  allowlist: Allowlist,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(allowlist)) {
    if (key in record) {
      const sanitized = sanitizeValue(record[key], spec);
      if (sanitized !== undefined) out[key] = sanitized;
    }
  }
  return out;
}

/**
 * Julie provider helper.
 *
 * @param body - Input value.
 * @returns Result value.
 */
function sanitizePaymentDetails(body: unknown): unknown {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return undefined;
  const record = body as Record<string, unknown>;
  const out = sanitizeAllowlisted(record, PAYMENT_ALLOWLIST);
  if (Array.isArray(record.accepts)) {
    out.accepts = record.accepts.slice(0, MAX_ARRAY_ITEMS).map(item => {
      if (item === null || typeof item !== "object") return {};
      const picked: Record<string, unknown> = {};
      for (const key of PAYMENT_ACCEPT_KEYS) {
        if (key in (item as Record<string, unknown>)) {
          picked[key] = sanitizeValue((item as Record<string, unknown>)[key], true);
        }
      }
      return picked;
    });
  }
  return out;
}

/**
 * Perform one GET against the Julie API and return a JSON string containing
 * only allowlisted, sanitized, size-capped fields. Raw response bodies are
 * never passed through to the agent (prompt-injection surface).
 *
 * Fail-closed payment handling: Julie allows 10 free checks per UTC day per
 * caller, then answers HTTP 402 with x402 payment terms ($0.01, Base USDC).
 * This client NEVER pays, signs, or retries with payment on its own. On 402
 * it returns the payment-required details so the calling agent / operator can
 * decide whether to pay through a separate x402-capable action and retry.
 * No audit verdict is ever fabricated when payment is required.
 *
 * @param config - Input value.
 * @param path - Input value.
 * @param params - Input value.
 * @param allowlist - Input value.
 * @returns Result value.
 */
async function julieGet(
  config: JulieClientConfig,
  path: string,
  params: Record<string, string>,
  allowlist: Allowlist,
): Promise<string> {
  const { baseUrl, fetchFn, timeoutMs } = resolveConfig(config);
  if (!validateBaseUrl(baseUrl)) {
    return JSON.stringify({
      error: "invalid_base_url",
      message:
        "Julie baseUrl must be a valid https:// URL without embedded credentials. No request was made and no verdict is available.",
    });
  }
  const query = new URLSearchParams(params).toString();
  const url = query ? `${baseUrl}${path}?${query}` : `${baseUrl}${path}`;

  let response: { status: number; text: () => Promise<string> };
  try {
    response = await fetchFn(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
      // Never follow redirects to a different origin.
      redirect: "error",
    });
  } catch (error) {
    return JSON.stringify({
      error: "julie_request_failed",
      message: `Could not reach Julie Security Network: ${sanitizeOnchainMetadata(
        error instanceof Error ? error.message : String(error),
        MAX_STRING_CHARS,
      )}`,
    });
  }

  const text = await response.text();
  if (text.length > JULIE_MAX_RESPONSE_CHARS) {
    return JSON.stringify({
      error: "julie_response_too_large",
      status: response.status,
      message:
        "Julie Security Network response exceeded the size cap and was discarded. No audit verdict is available; do not treat this contract as checked.",
    });
  }
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = undefined; // non-JSON: never pass raw text to the agent
    }
  }

  if (response.status === 402) {
    return JSON.stringify({
      payment_required: true,
      status: 402,
      protocol: "x402",
      price_usd: JULIE_PRICE_USD,
      network: "Base",
      asset: "USDC",
      free_checks_per_day: JULIE_FREE_CHECKS_PER_DAY,
      message:
        `Julie's free quota (${JULIE_FREE_CHECKS_PER_DAY} checks per UTC day per caller) is used up. ` +
        `This check costs $${JULIE_PRICE_USD} via x402 (Base USDC). ` +
        "No audit was performed and no payment was made by this action. " +
        "Pay through an x402-capable action/provider if you choose, then retry this check.",
      payment_details: sanitizePaymentDetails(body),
    });
  }

  if (response.status < 200 || response.status >= 300 || body === undefined) {
    return JSON.stringify({
      error: "julie_api_error",
      status: response.status,
      message: `Julie Security Network returned HTTP ${response.status}. No audit verdict is available; do not treat this contract as checked.`,
    });
  }

  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return JSON.stringify({
      error: "julie_unrecognized_response",
      status: response.status,
      message:
        "Julie Security Network returned an unrecognized response shape. No audit verdict is available; do not treat this contract as checked.",
    });
  }

  return JSON.stringify(sanitizeAllowlisted(body as Record<string, unknown>, allowlist));
}

/**
 * Full contract audit: GET /api/audit?contract=&chain=
 *
 * @param config - Input value.
 * @param args - Input value.
 * @returns Result value.
 */
export async function auditContract(config: JulieClientConfig, args: AuditArgs): Promise<string> {
  const contract = args.contract?.trim();
  if (!contract) {
    return JSON.stringify({
      error: "missing_contract",
      message:
        "A token contract address is required. Ask the user for the contract address before proceeding.",
    });
  }
  if (!EVM_ADDRESS_REGEX.test(contract) && !SOLANA_ADDRESS_REGEX.test(contract)) {
    return JSON.stringify({
      error: "invalid_contract",
      message:
        "Contract must be an EVM 0x address (40 hex chars) or a Solana base58 address. No request was made.",
    });
  }
  const chain = (args.chain ?? "base").trim().toLowerCase() || "base";
  if (!CHAIN_SLUG_REGEX.test(chain)) {
    return JSON.stringify({
      error: "invalid_chain",
      message:
        "Chain must be a lowercase slug such as 'base', 'ethereum', or 'solana'. No request was made.",
    });
  }
  return julieGet(config, JULIE_AUDIT_PATH, { contract, chain }, AUDIT_ALLOWLIST);
}

/**
 * Focused honeypot check. Uses the same Julie audit endpoint and extracts the
 * honeypot / verdict fields when present, so an agent can gate a buy/swap on
 * a small, unambiguous answer. If the response has no recognizable verdict
 * fields, a structured no-verdict error is returned rather than raw data.
 *
 * @param config - Input value.
 * @param args - Input value.
 * @returns Result value.
 */
export async function checkHoneypot(config: JulieClientConfig, args: AuditArgs): Promise<string> {
  const raw = await auditContract(config, args);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return JSON.stringify({
      error: "julie_unrecognized_response",
      message: "No audit verdict is available; do not treat this contract as checked.",
    });
  }
  if (parsed === null || typeof parsed !== "object") {
    return JSON.stringify({
      error: "julie_unrecognized_response",
      message: "No audit verdict is available; do not treat this contract as checked.",
    });
  }

  const record = parsed as Record<string, unknown>;
  // Payment-required and error responses pass through untouched (fail-closed).
  if (record.payment_required === true || typeof record.error === "string") {
    return raw;
  }

  const verdictKeys = [
    "honeypot",
    "is_honeypot",
    "isHoneypot",
    "verdict",
    "risk",
    "risk_level",
    "score",
    "quarantined",
    "certification_status",
    "technical_risk",
  ];
  const picked: Record<string, unknown> = {};
  for (const key of verdictKeys) {
    if (key in record) picked[key] = record[key];
  }
  if (Object.keys(picked).length === 0) {
    return JSON.stringify({
      error: "julie_unrecognized_response",
      contract: args.contract.trim(),
      chain: (args.chain ?? "base").trim().toLowerCase() || "base",
      message:
        "Julie returned no recognizable verdict fields. No audit verdict is available; do not treat this contract as checked.",
    });
  }

  return JSON.stringify({
    contract: args.contract.trim(),
    chain: (args.chain ?? "base").trim().toLowerCase() || "base",
    ...picked,
    note:
      "Verdict fields from Julie Security Network (juliesecuritynetwork.com). " +
      "A quarantine flag means the contract is uncertified / flagged for review, not proof of a scam. " +
      "Use audit_contract for the full report.",
  });
}

/**
 * Quarantine status: GET /api/quarantine/count (free, no payment).
 *
 * @param config - Input value.
 * @returns Result value.
 */
export async function quarantineStatus(config: JulieClientConfig): Promise<string> {
  return julieGet(config, JULIE_QUARANTINE_COUNT_PATH, {}, QUARANTINE_ALLOWLIST);
}
