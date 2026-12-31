/**
 * Julie API constants. Defined here (rather than imported) so the client has
 * zero imports and can be unit-tested standalone; constants.ts re-exports
 * these for the usual AgentKit provider layout.
 */
export const JULIE_BASE_URL = "https://juliesecuritynetwork.com";
export const JULIE_AUDIT_PATH = "/api/audit";
export const JULIE_QUARANTINE_COUNT_PATH = "/api/quarantine/count";
/** 10 free checks per UTC day per caller, then $0.01 via x402 (Base USDC). */
export const JULIE_FREE_CHECKS_PER_DAY = 10;
export const JULIE_PRICE_USD = "0.01";
export const JULIE_REQUEST_TIMEOUT_MS = 15_000;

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
  },
) => Promise<{
  status: number;
  text: () => Promise<string>;
}>;

export interface JulieClientConfig {
  /** Override the API base URL (defaults to https://juliesecuritynetwork.com). */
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

function resolveConfig(config: JulieClientConfig): Required<JulieClientConfig> {
  return {
    baseUrl: (config.baseUrl ?? JULIE_BASE_URL).replace(/\/+$/, ""),
    fetchFn: config.fetchFn ?? (globalThis.fetch as unknown as JulieFetchFn),
    timeoutMs: config.timeoutMs ?? JULIE_REQUEST_TIMEOUT_MS,
  };
}

async function parseBody(text: string): Promise<unknown> {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * Perform one GET against the Julie API and return a JSON string.
 *
 * Fail-closed payment handling: Julie allows 10 free checks per UTC day per
 * caller, then answers HTTP 402 with x402 payment terms ($0.01, Base USDC).
 * This client NEVER pays, signs, or retries with payment on its own. On 402
 * it returns the payment-required details so the calling agent / operator can
 * decide whether to pay through a separate x402-capable action and retry.
 * No audit verdict is ever fabricated when payment is required.
 */
async function julieGet(
  config: JulieClientConfig,
  path: string,
  params: Record<string, string>,
): Promise<string> {
  const { baseUrl, fetchFn, timeoutMs } = resolveConfig(config);
  const query = new URLSearchParams(params).toString();
  const url = query ? `${baseUrl}${path}?${query}` : `${baseUrl}${path}`;

  let response: { status: number; text: () => Promise<string> };
  try {
    response = await fetchFn(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return JSON.stringify({
      error: "julie_request_failed",
      message: `Could not reach Julie Security Network (${baseUrl}): ${
        error instanceof Error ? error.message : String(error)
      }`,
      url,
    });
  }

  const body = await parseBody(await response.text());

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
      payment_details: body,
      url,
    });
  }

  if (response.status < 200 || response.status >= 300) {
    return JSON.stringify({
      error: "julie_api_error",
      status: response.status,
      message: `Julie Security Network returned HTTP ${response.status}. No audit verdict is available; do not treat this contract as checked.`,
      details: body,
      url,
    });
  }

  return typeof body === "string" ? body : JSON.stringify(body);
}

/** Full contract audit: GET /api/audit?contract=&chain= */
export async function auditContract(
  config: JulieClientConfig,
  args: AuditArgs,
): Promise<string> {
  const contract = args.contract?.trim();
  if (!contract) {
    return JSON.stringify({
      error: "missing_contract",
      message: "A token contract address is required. Ask the user for the contract address before proceeding.",
    });
  }
  return julieGet(config, JULIE_AUDIT_PATH, {
    contract,
    chain: (args.chain ?? "base").trim() || "base",
  });
}

/**
 * Focused honeypot check. Uses the same Julie audit endpoint and extracts the
 * honeypot / verdict fields when present, so an agent can gate a buy/swap on
 * a small, unambiguous answer. If the response has no recognizable verdict
 * fields, the full audit response is returned unchanged rather than guessed.
 */
export async function checkHoneypot(
  config: JulieClientConfig,
  args: AuditArgs,
): Promise<string> {
  const raw = await auditContract(config, args);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
  if (parsed === null || typeof parsed !== "object") return raw;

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
  if (Object.keys(picked).length === 0) return raw;

  return JSON.stringify({
    contract: args.contract.trim(),
    chain: (args.chain ?? "base").trim() || "base",
    ...picked,
    note:
      "Verdict fields from Julie Security Network (juliesecuritynetwork.com). " +
      "A quarantine flag means the contract is uncertified / flagged for review, not proof of a scam. " +
      "Use audit_contract for the full report.",
  });
}

/** Quarantine status: GET /api/quarantine/count (free, no payment). */
export async function quarantineStatus(config: JulieClientConfig): Promise<string> {
  return julieGet(config, JULIE_QUARANTINE_COUNT_PATH, {});
}
