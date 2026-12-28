/**
 * Base URL for the Valid8 API
 */
export const VALID8_BASE_URL = "https://quicksilveralgo.com";

/**
 * API paths for the Valid8 decision surfaces
 */
export const VALID8_PATHS = {
  precheckCounterparty: "/api/x402/precheck/counterparty",
  authorizeIntent: "/api/x402/authorize-intent",
  verifyProof: "/api/x402/verify-proof",
  witnesses: "/api/network/witnesses",
  quorum: "/api/network/quorum/",
  jwks: "/.well-known/jwks.json",
  clearancePolicy: "/.well-known/x402-clearance-policy.json",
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
 * Maximum depth kept when sanitizing a response
 */
export const VALID8_MAX_DEPTH = 8;

/**
 * Maximum number of array items kept when sanitizing a response
 */
export const VALID8_MAX_ARRAY_ITEMS = 50;

/**
 * Maximum number of object keys kept when sanitizing a response
 */
export const VALID8_MAX_OBJECT_KEYS = 50;

/**
 * Object keys removed from any Valid8 response
 */
export const VALID8_DROPPED_KEYS = ["eligibility", "tier", "apikey", "secret", "privatekey"];
