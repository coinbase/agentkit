/** Killflag token-risk API (pay per call in USDC on Base via x402, no API key). */
export const KILLFLAG_BASE_URL = "https://killflag-production.up.railway.app";

/** Chains Killflag can simulate a buy, transfer and sell on. */
export const KILLFLAG_CHAINS = ["base", "eth", "polygon", "arb", "op", "avax"] as const;

/** Default spend cap per check, in USDC. A check currently costs 0.05 USDC. */
export const DEFAULT_MAX_PAYMENT_USDC = 0.1;

/** x402 network ids the payment can be made on (USDC on Base). */
export const PAYMENT_NETWORKS = ["eip155:8453"];
