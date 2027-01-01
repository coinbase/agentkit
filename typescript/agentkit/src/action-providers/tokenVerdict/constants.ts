/**
 * Production Token Verdict service.
 */
export const TOKEN_VERDICT_BASE_URL = "https://token-verdict-production.up.railway.app";

/**
 * The paid route, and its price: $0.02 USDC per call on Base.
 */
export const TOKEN_VERDICT_PATH = "/v1/verdict";
export const TOKEN_VERDICT_PRICE = "$0.02";

/**
 * Payments settle in USDC on Base mainnet (CAIP-2), whichever chain's
 * token market is being analyzed.
 */
export const BASE_NETWORK = "eip155:8453" as const;

/**
 * USDC contract on Base mainnet — the only asset Token Verdict accepts.
 */
export const BASE_USDC_ADDRESS = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

/**
 * The only recipient Token Verdict payments may go to. The spend guard
 * pins this address: a challenge naming any other payTo is refused
 * before anything is signed.
 */
export const TOKEN_VERDICT_PAY_TO = "0xb33552AD6a8Db13Da464674C40b90A82f80C79D5";

/**
 * USDC has 6 decimals; the spend guard converts dollar amounts to
 * atomic units with this.
 */
export const USDC_DECIMALS = 6;
