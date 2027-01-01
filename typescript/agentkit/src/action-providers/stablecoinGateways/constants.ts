/**
 * Default Stablecoin Gateways API origin. No API key is required; calls pay over x402 v2.
 */
export const STABLECOIN_GATEWAYS_DEFAULT_BASE_URL = "https://api.stablecoingateways.com";

/**
 * Default maximum USDC, in whole units, that one call may spend.
 * Quotes above this cap are refused before the wallet signs.
 */
export const STABLECOIN_GATEWAYS_DEFAULT_MAX_PAYMENT_USDC = 0.05;

/**
 * Published price for `screen_crypto_address`, in whole USDC.
 */
export const SCREEN_CRYPTO_ADDRESS_PRICE_USDC = 0.002;

/**
 * Published price for `counterparty_check` and `merchant_check`, in whole USDC.
 */
export const BUSINESS_CHECK_PRICE_USDC = 0.01;

/**
 * OFAC digital-currency-address lookup.
 */
export const SCREEN_CRYPTO_ADDRESS_PATH = "/v1/sanctions/address";

/**
 * One-call KYB preflight for a business counterparty.
 */
export const COUNTERPARTY_CHECK_PATH = "/v1/counterparty-check";

/**
 * Neutral merchant facts (domain, sanctions, LEI, SEC).
 */
export const MERCHANT_CHECK_PATH = "/v1/merchant-check";

/**
 * Payment scheme this provider signs. Any other scheme in a quote is refused.
 */
export const STABLECOIN_GATEWAYS_PAYMENT_SCHEME = "exact";

/**
 * The only `payTo` addresses this provider will pay, by AgentKit network id.
 * Taken from the live unpaid 402 of api.stablecoingateways.com (Base USDC; Base Sepolia with the testnet quote).
 * A quote that names any other recipient is refused before the wallet signs, so a
 * compromised server or a custom `baseUrl` cannot redirect payments.
 * There is deliberately no configuration override.
 */
export const STABLECOIN_GATEWAYS_PAY_TO: Readonly<Record<string, string>> = Object.freeze({
  "base-mainnet": "0x39BF4378b74f9E19c5113b00b01f57d94537bad1",
  "base-sepolia": "0x3177FA489523ddF60f293898f7Ee5912576f3d9b",
});

/**
 * Timeout for each HTTP request to the API, in milliseconds.
 */
export const STABLECOIN_GATEWAYS_REQUEST_TIMEOUT_MS = 30_000;

/**
 * Largest response body, in bytes, that is read from the API.
 */
export const STABLECOIN_GATEWAYS_MAX_RESPONSE_BYTES = 512 * 1024;

/**
 * Required wording for every action description.
 */
export const NEUTRAL_FACTS_DISCLAIMER =
  "Results are neutral sourced facts, not a compliance determination; individuals are not screened.";
