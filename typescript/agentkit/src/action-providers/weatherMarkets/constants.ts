/**
 * Default base URL of the x402 Weather Agent API.
 */
export const WEATHER_MARKETS_DEFAULT_BASE_URL = "https://x402-weather-agent.onrender.com";

/**
 * Address the x402 Weather Agent is paid to. Paid actions only sign payments to this address
 * (unless overridden in the provider config).
 */
export const WEATHER_MARKETS_DEFAULT_PAY_TO = "0x604052C4C5E1b179B24F470aC9eBdFcC2E8ADc51";

/**
 * CAIP-2 network id for Base mainnet, the only network the paid actions pay on.
 */
export const BASE_MAINNET_CAIP2 = "eip155:8453";

/**
 * USDC on Base mainnet.
 */
export const BASE_USDC_ADDRESS = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

/**
 * Listed prices of the paid routes, in atomic USDC units (6 decimals).
 */
export const PAID_ROUTE_PRICES = {
  marketBrief: 30_000n, // $0.03
  signal: 20_000n, // $0.02
} as const;

/**
 * Default per-payment cap in whole USDC. Covers the most expensive paid action used here ($0.03).
 */
export const DEFAULT_MAX_PAYMENT_USDC = 0.05;

/**
 * Timeout for each request to the API, in milliseconds. The service can take a few seconds
 * to wake up, and the all-markets route reads ~50 stations.
 */
export const REQUEST_TIMEOUT_MS = 45_000;

/**
 * Cities with a paid market brief and signal, used when the live list cannot be read.
 * The live list comes from `GET /` (`marketCities`).
 */
export const FALLBACK_MARKET_BRIEF_CITIES: Record<string, string> = {
  NYC: "KLGA",
  Chicago: "KORD",
  Miami: "KMIA",
  Houston: "KHOU",
  LA: "KLAX",
  SF: "KSFO",
  Denver: "KDEN",
  Seattle: "KSEA",
  Atlanta: "KATL",
  London: "EGLC",
  Toronto: "CYYZ",
  Paris: "LFPB",
  Tokyo: "RJTT",
  Istanbul: "LTFM",
};

/**
 * Maximum number of alert events returned by `get_temperature_settlement_alerts`.
 */
export const MAX_ALERT_EVENTS = 50;

/**
 * Pattern of a Polymarket highest-temperature event slug.
 */
export const MARKET_ID_PATTERN =
  /^highest-temperature-in-[a-z0-9-]+-on-(january|february|march|april|may|june|july|august|september|october|november|december)-\d{1,2}-\d{4}$/;
