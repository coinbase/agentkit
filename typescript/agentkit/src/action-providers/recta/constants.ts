/**
 * Recta's public API. Every endpoint used here is free, unsigned and needs no API key.
 */
export const RECTA_API_URL = "https://api.recta.build";

/**
 * EVM chains a Recta route can start from, by chain id, with the network name Recta's API uses.
 */
export const RECTA_NETWORK_BY_CHAIN_ID: Readonly<Record<string, string>> = {
  "1": "ethereum",
  "10": "optimism",
  "56": "bnb_chain",
  "130": "unichain",
  "137": "polygon",
  "143": "monad",
  "999": "hyperevm",
  "5042": "arc",
  "8453": "base",
  "42161": "arbitrum",
  "43114": "avalanche",
  "57073": "ink",
  "59144": "linea",
};

/**
 * EVM networks a Recta route from one of the source chains above can end on, with the same asset on both sides.
 */
export const RECTA_DESTINATION_NETWORKS = [
  "arbitrum",
  "arc",
  "avalanche",
  "base",
  "bnb_chain",
  "ethereum",
  "hyperevm",
  "ink",
  "linea",
  "monad",
  "optimism",
  "plasma",
  "polygon",
  "robinhood_chain",
  "unichain",
] as const;

/**
 * Stablecoins Recta compares routes for.
 */
export const RECTA_ASSETS = ["USDC", "USDT", "USDG"] as const;

/**
 * Routes Recta compares on its corridors.
 */
export const RECTA_COMPARED_ROUTES = [
  "across",
  "cctp_v2_fast",
  "cctp_v2_standard",
  "debridge_dln",
  "lifi",
  "relay",
  "stargate_v2",
  "usdg_oft",
  "usdt0",
] as const;

/**
 * Routes an agent can declare as the one it would use without Recta.
 */
export const RECTA_BASELINE_PROVIDERS = [
  "across",
  "stargate_v2",
  "usdt0",
  "usdg_oft",
  "debridge_dln",
  "lifi",
] as const;

/**
 * How long a read of Recta's coverage or saving odds may take.
 */
export const RECTA_READ_TIMEOUT_MS = 10_000;

/**
 * How long a route comparison may take: Recta reads the chains before it answers.
 */
export const RECTA_COMPARE_TIMEOUT_MS = 20_000;

/**
 * The largest answer read from Recta's API, in bytes. A larger one is refused unread.
 */
export const RECTA_MAX_RESPONSE_BYTES = 64 * 1024;

/**
 * Recta's fee: 5 % of the saving, in basis points.
 */
export const RECTA_FEE_BPS = 500n;

/**
 * Refusal codes in Recta's API contract for the three endpoints used here: the request validation codes, the trial's
 * own refusals, the access layer's, and the two reads'. Any other code is reported as UNKNOWN, so the API can add codes
 * without breaking the provider and no other text reaches the model.
 */
export const RECTA_REFUSAL_CODES = [
  // Request validation.
  "AMOUNT_INVALID",
  "AMOUNT_NOT_EXACTLY_REPRESENTABLE",
  "AMOUNT_OUT_OF_RANGE",
  "BASELINE_REQUIRED",
  "BODY_NOT_OBJECT",
  "CCTP_MODE_NOT_SELF",
  "COMMERCIAL_REQUEST_MISMATCH",
  "CORRIDOR_NOT_SUPPORTED",
  "DESTINATION_AUTHORITY_INCOMPATIBLE",
  "EXECUTION_ENVELOPE_ABSENT",
  "FIELD_INVALID",
  "FIELD_REQUIRED",
  "SAME_CHAIN_NOT_SUPPORTED",
  "SCHEMA_VERSION_REQUIRED",
  "SCHEMA_VERSION_UNSUPPORTED",
  "SENDER_PLACEHOLDER",
  "SENDER_REQUIRED",
  "UNKNOWN_FIELD",
  "VALUE_OUT_OF_RANGE",
  // Trial evaluation.
  "BASELINE_INADMISSIBLE",
  "BASELINE_ROUTE_NOT_VERIFIABLE",
  "CAPTURE_FAILED_CLOSED",
  "DECLARED_ROUTE_REFUSES",
  "MALFORMED_REQUEST_BODY",
  "ONE_TRANSFER_PER_REQUEST",
  "REQUEST_TOO_LARGE",
  "SERVICE_NOT_READY",
  "TRIAL_BUSY",
  "TRIAL_EVM_SOURCES_ONLY",
  "TRIAL_LIMIT_REACHED",
  "TRIAL_UNAVAILABLE",
  // Access layer.
  "CONFIG_INVALID",
  "EMERGENCY_STOP",
  "RATE_LIMITED",
  // Coverage and saving odds reads.
  "FIT_CHECK_PARAMETER_INVALID",
  "SAVING_ODDS_PARAMETER_INVALID",
  "SAVING_ODDS_UNAVAILABLE",
] as const;

/**
 * Why Recta could not prove a saving or its absence (outcome NOT_PROVEN), as in Recta's API contract. Any other
 * reason is reported as null.
 */
export const RECTA_UNVERIFIED_REASONS = [
  "ACROSS_FILL_PATH_EVIDENCE_DEFECT",
  "BASELINE_OUTSIDE_CONSTRAINT_SET",
  "BASELINE_TOKEN_LEG_UNBOUNDED",
  "CAPTURE_EVIDENCE_DEFECT",
  "CAPTURE_NOT_CAPTURED",
  "COMMERCIAL_HORIZON_EXPIRED",
  "DECISION_INSTANT_BEFORE_SOURCE_ANCHOR",
  "DECISION_INSTANT_INVALID",
  "JOINT_VOS_POLICY_DEFECT",
  "JOINT_VOS_POLICY_NOT_CONFIGURED",
  "NO_ADMISSIBLE_COMPETITOR",
  "NUMERAIRE_NOT_USDC",
  "PRICE_BOUND_UNAVAILABLE",
  "PRICE_REFERENCE_DEFECT",
  "PRICE_REFERENCE_UNAVAILABLE",
  "TOKEN_LEG_BOUND_UNAVAILABLE",
] as const;
