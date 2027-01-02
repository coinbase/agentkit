/**
 * Base URL of the Landed API.
 */
export const LANDED_API_URL = "https://api.landedfx.com/api/v1";

/**
 * How long a request to Landed may take. A fresh quote asks several providers at once.
 */
export const LANDED_REQUEST_TIMEOUT_MS = 60_000;

/**
 * The largest response body to read. The biggest real one, the list of assets, is about 0.1 MB.
 */
export const LANDED_MAX_RESPONSE_BYTES = 1024 * 1024;

/**
 * How long the list of assets Landed supports is kept before it is fetched again.
 */
export const LANDED_ASSETS_TTL_MS = 10 * 60_000;

/**
 * Maps AgentKit network ids to Landed chain ids. Landed supports mainnets only.
 */
export const NETWORK_ID_TO_LANDED_CHAIN: Record<string, string> = {
  "ethereum-mainnet": "eth",
  "base-mainnet": "base",
  "arbitrum-mainnet": "arb",
  "optimism-mainnet": "op",
  "polygon-mainnet": "polygon",
};

/**
 * The placeholder some providers put in a trackingId, to be replaced by the hash of the deposit transaction.
 */
export const TX_HASH_PLACEHOLDER = "{txHash}";
