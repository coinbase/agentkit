/** Default QEDFY gateway, used for free reads (status). */
export const QEDFY_API_URL = "https://api.qedfy.com";

/** Default endpoint for paid checks: the QEDFY TDX enclave itself (x402 v2 on Base mainnet). */
export const QEDFY_NODE_URL = "https://p8090.m357.opf-mainnet-rofl-35.rofl.app";

/** How long a signed payment is re-sent (never re-signed) while the node is settling or briefly unavailable. */
export const QEDFY_PAYMENT_WAIT_SECONDS = 90;

/** CAIP-2 network id of Base mainnet, the only network QEDFY accepts payment on. */
export const QEDFY_NETWORK = "eip155:8453";

/** Base mainnet chain id, bound into every M4CALL01 receipt. */
export const QEDFY_CHAIN_ID = 8453;

/** USDC on Base mainnet (lowercase). */
export const QEDFY_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

/** QEDFY treasury Safe on Base mainnet that receives the per-check fee (lowercase). */
export const QEDFY_PAY_TO = "0x06ff39b10ac09d48f391aadec277b6e093676826";

/** Default and maximum accepted price per check: 0.25 USDC in atomic units (6 decimals). */
export const QEDFY_MAX_PRICE_ATOMS = 250000n;

/** Pinned Ed25519 issuer key of the QEDFY node (hex). Receipts signed by any other key are rejected. */
export const QEDFY_ISSUER_KEYS: readonly string[] = [
  "ad284d1b606fcef165989ade94f4ad4c62bcb0f303b9d1dec7b42fe2ec10a660",
];

/** Domain separator of the node-signed /v1/stats document. */
export const QEDFY_STATS_DOMAIN = "QEDFY-P1-STATS-v1";
