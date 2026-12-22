/**
 * Base URL for the x402 Bazaar API.
 */
export const API_BASE_URL = "https://402.com.tr/api/x402";

/**
 * token-verdict endpoint + token query param, per token chain. Every chain's
 * verdict settles in USDC on Base, so the EVM paid path covers all of them.
 */
export const CHAIN_ENDPOINTS = {
  base: { endpoint: "token-verdict", param: "address" },
  arbitrum: { endpoint: "arb-token-verdict", param: "address" },
  ethereum: { endpoint: "eth-token-verdict", param: "address" },
  optimism: { endpoint: "op-token-verdict", param: "address" },
  bsc: { endpoint: "bsc-token-verdict", param: "address" },
  polygon: { endpoint: "polygon-token-verdict", param: "address" },
  avalanche: { endpoint: "avax-token-verdict", param: "address" },
  linea: { endpoint: "linea-token-verdict", param: "address" },
  unichain: { endpoint: "unichain-token-verdict", param: "address" },
  sonic: { endpoint: "sonic-token-verdict", param: "address" },
  scroll: { endpoint: "scroll-token-verdict", param: "address" },
  berachain: { endpoint: "bera-token-verdict", param: "address" },
  worldchain: { endpoint: "world-token-verdict", param: "address" },
  solana: { endpoint: "sol-token-verdict", param: "mint" },
} as const;

/**
 * Base URL for the x402 Bazaar token-verdict endpoint (Base). Kept for back-compat.
 */
export const TOKEN_VERDICT_URL = `${API_BASE_URL}/token-verdict`;

/**
 * Agent wallet networks this provider activates on. Token screening itself works
 * for tokens on every chain in CHAIN_ENDPOINTS via the `chain` input regardless.
 */
export const SUPPORTED_NETWORKS = ["base-mainnet", "arbitrum-mainnet"] as const;

/**
 * USDC on Base — the asset the x402 challenge is priced in.
 */
export const USDC_BASE_ADDRESS = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
