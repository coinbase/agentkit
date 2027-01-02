export const AGICHAINAI_API_URL = "https://agichainai-notary.aslanklc04.workers.dev";

export const SUPPORTED_NETWORKS = ["base-mainnet"];

/**
 * Routers the guarded swap is allowed to send to. Any other `to` address in the
 * returned transaction is refused before anything is signed.
 */
export const DEFAULT_ALLOWED_ROUTERS = [
  "0x6A000F20005980200259B80c5102003040001068", // Velora (ParaSwap) Augustus v6.2
];

/** Assets the guarded swap can pay with (buy) or receive (sell) on Base. */
export const PAY_ASSETS = {
  ETH: { address: null, decimals: 18 },
  USDC: { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6 },
  USDT: { address: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", decimals: 6 },
  cbBTC: { address: "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf", decimals: 8 },
} as const;

export type PayAsset = keyof typeof PAY_ASSETS;

/** Time limit for a single API request. */
export const REQUEST_TIMEOUT_MS = 30_000;

/** Largest API response that is read; anything bigger is rejected. */
export const MAX_RESPONSE_BYTES = 256 * 1024;
