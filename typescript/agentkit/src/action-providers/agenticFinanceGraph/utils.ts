import {
  ADDRESS_WARNINGS,
  BINDING_METHODS,
  LIVENESS_LEVELS,
  TEXT_SHAPES,
  USDC_DECIMALS,
} from "./constants";
import { AddressFacts, AgentSummary, Detection } from "./types";

const ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;

/**
 * Status and parsed JSON body of an API response.
 */
export interface ApiResult<T> {
  status: number;
  body: T | null;
}

/**
 * Options for a single API request.
 */
export interface RequestOptions {
  apiKey?: string;
  timeoutMs: number;
}

/**
 * Sends a GET request to the API and parses the JSON body.
 * A body that is not JSON is returned as null; redirects, network errors and timeouts throw.
 *
 * @param baseUrl - The API base URL, without a trailing slash
 * @param path - The request path, beginning with a slash
 * @param options - The request options (optional API key and timeout)
 * @returns The response status and parsed body
 */
export async function getJson<T>(
  baseUrl: string,
  path: string,
  options: RequestOptions,
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.apiKey) {
    headers.authorization = `Bearer ${options.apiKey}`;
  }

  const response = await fetch(`${baseUrl}${path}`, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(options.timeoutMs),
  });

  let body: T | null = null;
  try {
    body = (await response.json()) as T;
  } catch {
    body = null;
  }

  return { status: response.status, body };
}

/**
 * Explains an answer that cannot be used.
 *
 * @param status - The response status
 * @returns The error to throw
 */
export function unusableAnswer(status: number): Error {
  return new Error(
    status === 200
      ? "the API sent an answer that could not be read"
      : `HTTP error! status: ${status}`,
  );
}

/**
 * Returns a text from the API only if it has the expected shape, so that no free text from
 * outside reaches the model. Anything else becomes null.
 *
 * @param value - The value to check
 * @param shape - What the value should be
 * @returns The text, or null
 */
export function cleanText(value: unknown, shape: keyof typeof TEXT_SHAPES): string | null {
  return typeof value === "string" && TEXT_SHAPES[shape].test(value) ? value : null;
}

/**
 * Returns the value if it is a boolean, or null. A missing answer stays missing: it is never
 * read as a no.
 *
 * @param value - The value to check
 * @returns The boolean, or null
 */
export function cleanBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/**
 * Returns the address if it is a well-formed 0x address, or null.
 * Accepts a CAIP-10 account id (eip155:8453:0x...) and returns its address part.
 *
 * @param value - The value to check
 * @returns The address, or null
 */
export function cleanAddress(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const address = value.includes(":") ? value.slice(value.lastIndexOf(":") + 1) : value;
  return ADDRESS_REGEX.test(address) ? address : null;
}

/**
 * Returns the value if it is a finite number, or null.
 *
 * @param value - The value to check
 * @returns The number, or null
 */
export function cleanNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Rounds a USD amount to cents.
 *
 * @param value - The amount in USD
 * @returns The amount rounded to two decimals, or null if it is not a number
 */
export function roundUsd(value: unknown): number | null {
  const amount = cleanNumber(value);
  return amount === null ? null : Math.round(amount * 100) / 100;
}

/**
 * Converts USDC base units (6 decimals, as a decimal string) to a USD decimal string without
 * floating-point rounding.
 *
 * @param value - The amount in USDC base units, e.g. "1234500"
 * @returns The amount in USD, e.g. "1.2345", or null if the value is missing or malformed
 */
export function formatUsdcBaseUnits(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{1,40}$/.test(value)) {
    return null;
  }
  const padded = value.padStart(USDC_DECIMALS + 1, "0");
  const whole = padded.slice(0, -USDC_DECIMALS).replace(/^0+(?=\d)/, "");
  const fraction = padded.slice(-USDC_DECIMALS).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

/**
 * Describes a public liveness level.
 *
 * @param level - The liveness level (7, 8 or 9)
 * @returns What the level means
 */
export function describeLevel(level: number): string {
  return LIVENESS_LEVELS[level] ?? "Below the public rank, which starts at L7.";
}

/**
 * Puts what is known about an address into sentences, and names what could not be read.
 *
 * @param facts - The facts about the address
 * @returns The warnings, and the output fields whose answer is missing
 */
export function describeAddressFacts(facts: AddressFacts) {
  const warnings: string[] = [];
  const unverified: string[] = [];
  if (facts.planted) warnings.push(ADDRESS_WARNINGS.planted);
  if (facts.takenOver) warnings.push(ADDRESS_WARNINGS.takenOver);
  if (facts.deadEnd) warnings.push(ADDRESS_WARNINGS.deadEnd);
  if (facts.planted === null) unverified.push("planted_copy");
  if (facts.takenOver === null) unverified.push("wallet_taken_over");
  if (facts.deadEnd === null) unverified.push("dead_end");
  return { warnings, unverified };
}

/**
 * Says which checks could not be made, so that no warning is not taken for a pass.
 *
 * @param unverified - The output fields whose answer is missing
 * @returns One sentence, or an empty list when everything was read
 */
export function describeUnverified(unverified: string[]): string[] {
  return unverified.length
    ? [
        `Not verified: ${unverified.join(", ")}. This could not be read, and a missing answer is not a pass.`,
      ]
    : [];
}

/**
 * Shapes a ranked agent for the model: only figures and identifiers the ledger computes, with the
 * meaning of its level and of its wallet binding spelled out here.
 *
 * @param agent - The agent as returned by the API
 * @param baseUrl - The API base URL, for the link to the agent's page
 * @returns The agent summary
 */
export function summarizeAgent(agent: AgentSummary, baseUrl: string) {
  const level = cleanNumber(agent.liveness);
  const bindMethod = cleanNumber(agent.bind_method);
  const slug = cleanText(agent.slug, "identifier");
  return {
    token_id: cleanText(agent.token_id, "identifier"),
    slug,
    chain: cleanText(agent.chain, "identifier"),
    profile: slug && `${baseUrl}/agent/${slug}`,
    registered_at: cleanText(agent.registered_at, "time"),
    liveness: {
      level: level === null ? null : `L${level}`,
      meaning: level === null ? null : describeLevel(level),
    },
    wallet: {
      address: cleanAddress(agent.wallet),
      bound_by: (bindMethod !== null && BINDING_METHODS[bindMethod]) || null,
      binding_confidence: cleanText(agent.binding_confidence, "identifier"),
      stablecoin_balance_usd: roundUsd(agent.stables_float),
      eip7702_delegate: cleanAddress(agent.delegated_7702),
    },
    payments: {
      count: cleanNumber(agent.pay?.events),
      total_usd: roundUsd(agent.pay?.usd),
      distinct_counterparties: cleanNumber(agent.pay?.counterparties),
      count_30d: cleanNumber(agent.pay?.events_30d),
      usd_30d: roundUsd(agent.pay?.usd_30d),
      first_payment_at: cleanText(agent.pay?.first, "time"),
      last_payment_at: cleanText(agent.pay?.last, "time"),
    },
    open_incidents: cleanNumber(agent.open_incidents),
  };
}

/**
 * Shapes a detection for the model: what kind of pattern, how severe and when. The API's own
 * sentence about it is left out.
 *
 * @param detection - The detection as returned by the API
 * @returns The detection summary
 */
export function summarizeDetection(detection: Detection) {
  return {
    kind: cleanText(detection.kind, "identifier"),
    severity: cleanText(detection.severity, "identifier"),
    at: cleanText(detection.at, "time"),
    live_incident: cleanBoolean(detection.live),
  };
}
