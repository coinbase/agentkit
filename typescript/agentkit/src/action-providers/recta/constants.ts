/**
 * Recta's public API. Every endpoint used here is free, unsigned and needs no API key.
 */
export const RECTA_API_URL = "https://api.recta.build";

/**
 * EVM chains a Recta route can start from, by chain id, with the network name Recta's API uses.
 */
export const RECTA_NETWORK_BY_CHAIN_ID: Readonly<Record<string, string>> = {
  "1": "ethereum",
  "10": "optimism",
  "56": "bnb_chain",
  "130": "unichain",
  "137": "polygon",
  "143": "monad",
  "999": "hyperevm",
  "5042": "arc",
  "8453": "base",
  "42161": "arbitrum",
  "43114": "avalanche",
  "57073": "ink",
  "59144": "linea",
};

/**
 * EVM networks a Recta route from one of the source chains above can end on, with the same asset on both sides.
 */
export const RECTA_DESTINATION_NETWORKS = [
  "arbitrum",
  "arc",
  "avalanche",
  "base",
  "bnb_chain",
  "ethereum",
  "hyperevm",
  "ink",
  "linea",
  "monad",
  "optimism",
  "plasma",
  "polygon",
  "robinhood_chain",
  "unichain",
] as const;

/**
 * Stablecoins Recta compares routes for.
 */
export const RECTA_ASSETS = ["USDC", "USDT", "USDG"] as const;

/**
 * Routes Recta compares on its corridors.
 */
export const RECTA_COMPARED_ROUTES = [
  "across",
  "cctp_v2_fast",
  "cctp_v2_standard",
  "debridge_dln",
  "lifi",
  "relay",
  "stargate_v2",
  "usdg_oft",
  "usdt0",
] as const;

/**
 * Routes an agent can declare as the one it would use without Recta.
 */
export const RECTA_BASELINE_PROVIDERS = [
  "across",
  "stargate_v2",
  "usdt0",
  "usdg_oft",
  "debridge_dln",
  "lifi",
] as const;

/**
 * How long a read of Recta's coverage or saving odds may take.
 */
export const RECTA_READ_TIMEOUT_MS = 10_000;

/**
 * How long a route comparison may take: Recta reads the chains before it answers.
 */
export const RECTA_COMPARE_TIMEOUT_MS = 20_000;

/**
 * The largest answer read from Recta's API, in bytes. A larger one is refused unread.
 */
export const RECTA_MAX_RESPONSE_BYTES = 64 * 1024;

/**
 * Recta's fee: 5 % of the saving, in basis points.
 */
export const RECTA_FEE_BPS = 500n;
