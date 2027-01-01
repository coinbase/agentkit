/**
 * Base URL for the Valid8 API
 */
export const VALID8_BASE_URL = "https://quicksilveralgo.com";

/**
 * Issuer value found in live Valid8 liability artifacts
 */
export const VALID8_ISSUER = "https://valid8tion.xyz";

/**
 * API paths for the Valid8 decision surfaces
 */
export const VALID8_PATHS = {
  precheckCounterparty: "/api/x402/precheck/counterparty",
  authorizeIntent: "/api/x402/authorize-intent",
  witnesses: "/api/network/witnesses",
  quorum: "/api/network/quorum/",
  jwks: "/.well-known/jwks.json",
  clearancePolicy: "/.well-known/x402-clearance-policy.json",
  signers: "/.well-known/valid8-signers.json",
} as const;

/**
 * Timeout in milliseconds for a Valid8 request
 */
export const VALID8_REQUEST_TIMEOUT_MS = 8000;

/**
 * Maximum number of characters returned to the agent
 */
export const VALID8_MAX_RESPONSE_CHARS = 20000;

/**
 * Maximum number of characters kept for a single untrusted string
 */
export const VALID8_MAX_STRING_CHARS = 500;

/**
 * Maximum number of characters kept for a witness label
 */
export const VALID8_MAX_LABEL_CHARS = 80;

/**
 * Maximum number of URLs and hostnames kept from upstream data
 */
export const VALID8_MAX_URL_CHARS = 500;

/**
 * Maximum number of characters kept for a hostname
 */
export const VALID8_MAX_HOST_CHARS = 253;

/**
 * User agent sent with each Valid8 request
 */
export const VALID8_USER_AGENT = "coinbase-agentkit-valid8-provider";

/**
 * Chain id for Base
 */
export const BASE_CHAIN_ID = 8453;

/**
 * Maximum number of characters read from a Valid8 response body
 */
export const VALID8_MAX_BODY_CHARS = 1000000;

/**
 * Maximum number of array items kept in display data
 */
export const VALID8_MAX_ARRAY_ITEMS = 50;

/**
 * Maximum number of signature entries accepted in a quorum bundle
 */
export const VALID8_MAX_SIGNATURE_ENTRIES = 50;
