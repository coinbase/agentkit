/**
 * Triqee Action Provider Constants
 */
export const DEFAULT_GATEWAY_URL = "https://api.triqee.com";

export const REQUEST_TIMEOUT_MS = 10_000;
export const DEMO_SESSION_TIMEOUT_MS = 5_000;
export const MAX_RESPONSE_BYTES = 64 * 1024;
export const MAX_FIELD_LENGTH = 100;
export const MAX_SHORT_FIELD_LENGTH = 50;
export const MAX_SESSION_TOKEN_LENGTH = 256;
export const MAX_VENUES_ITEMS = 25;
export const MAX_ROUTE_ITEMS = 10;

export const USER_AGENT = "Coinbase-AgentKit-Triqee/1.0.0";

export const ACTION_NAMES = {
  GET_LEADLAG_DIVERGENCE: "get_leadlag_divergence",
  SIMULATE_FLASHFLOW_ARBITRAGE: "simulate_flashflow_arbitrage",
  GET_B20_INSTITUTIONAL_CARRY: "get_b20_institutional_carry",
} as const;

export const SUPPORTED_PAIRS = [
  "cbBTC/USDC",
  "WETH/USDC",
  "cbETH/WETH",
  "bCOIN-STK/USDC",
  "bTBILL-UST/USDC",
] as const;

export const SUPPORTED_NETWORKS = ["base-mainnet", "base-sepolia"] as const;
