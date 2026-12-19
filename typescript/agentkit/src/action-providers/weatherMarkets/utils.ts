/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Compact view of one market from `GET /settlement/today`, small enough to list ~50 markets
 * in one tool result.
 */
export interface MarketSummary {
  marketId: string;
  city: string;
  date: string;
  url: string | null;
  phase: string;
  settlementType: string | null;
  station: string | null;
  unit: string | null;
  hoursLeft: number | null;
  observedMax: number | null;
  observedMaxCelsius: number | null;
  observedMaxAt: string | null;
  lastObservationAgeMinutes: number | null;
  observedBracket: string | null;
  ruledOutBrackets: string[];
  liveBrackets: { label: string; yesPrice: number | null; containsObservedMax: boolean }[];
  favourite: { label: string; yesPrice: number | null; isDead: boolean } | null;
  stale: boolean;
  risks: string[];
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/**
 * Reduces a full settlement report to the facts an agent needs to compare with market prices.
 *
 * @param report - One entry of `markets` from `GET /settlement/today`
 * @returns The compact summary
 */
export function summarizeMarket(report: any): MarketSummary {
  const brackets: any[] = Array.isArray(report?.brackets) ? report.brackets : [];
  const observed = report?.observed ?? null;
  const favourite = report?.favourite ?? null;
  return {
    marketId: String(report?.marketId ?? ""),
    city: String(report?.city ?? ""),
    date: String(report?.date ?? ""),
    url: str(report?.url),
    phase: String(report?.phase ?? "unknown"),
    settlementType: str(report?.settlement?.type),
    station: str(report?.settlement?.station?.id),
    unit: str(report?.settlement?.unit),
    hoursLeft: num(report?.localDay?.hoursLeft),
    observedMax: num(observed?.maxMarketValue),
    observedMaxCelsius: num(observed?.maxCelsius),
    observedMaxAt: str(observed?.maxAt),
    lastObservationAgeMinutes: num(observed?.lastObservationAgeMinutes),
    observedBracket: str(report?.observedBracket),
    ruledOutBrackets: Array.isArray(report?.deadBrackets) ? report.deadBrackets.map(String) : [],
    liveBrackets: brackets
      .filter(b => b?.status !== "dead")
      .map(b => ({
        label: String(b?.label ?? ""),
        yesPrice: num(b?.yesPrice),
        containsObservedMax: b?.status === "contains_observed_max",
      })),
    favourite: favourite
      ? {
          label: String(favourite.label ?? ""),
          yesPrice: num(favourite.yesPrice),
          isDead: favourite.isDead === true,
        }
      : null,
    stale: report?.freshness?.stale === true,
    risks: Array.isArray(report?.risks)
      ? report.risks.map((r: any) => String(r?.note ?? r?.code ?? r))
      : [],
  };
}

/**
 * Matches a user-supplied city to a market-brief city key ("NYC", "LA", ...).
 * Accepts the key itself, the settlement station ICAO id, and common full names.
 *
 * @param input - City name or ICAO id
 * @param cities - Map of city key to station ICAO id
 * @returns The city key, or undefined when the city has no market brief
 */
export function resolveBriefCity(
  input: string,
  cities: Record<string, string>,
): string | undefined {
  const key = input.trim().toLowerCase().replace(/\s+/g, " ");
  const aliases: Record<string, string> = {
    "new york": "NYC",
    "new york city": "NYC",
    nyc: "NYC",
    "los angeles": "LA",
    "san francisco": "SF",
  };
  const entries = Object.entries(cities);
  const direct = entries.find(
    ([city, icao]) => city.toLowerCase() === key || icao.toLowerCase() === key,
  );
  if (direct) return direct[0];
  const alias = aliases[key];
  return alias && alias in cities ? alias : undefined;
}

/**
 * Decodes an x402 payment-response header (base64 JSON) if present.
 *
 * @param header - The raw header value
 * @returns The decoded object, the raw value when it is not base64 JSON, or null
 */
export function decodePaymentResponse(header: string | null): unknown {
  if (!header) return null;
  try {
    return JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  } catch {
    return { raw: header };
  }
}

/**
 * Converts whole USDC to atomic units (6 decimals), rounding down.
 *
 * @param usdc - Amount in whole USDC
 * @returns Atomic amount
 */
export function usdcToAtomic(usdc: number): bigint {
  return BigInt(Math.floor(usdc * 1_000_000 + 1e-6));
}
