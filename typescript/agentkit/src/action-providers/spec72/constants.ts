export const SPEC72_BASE_URL = "https://spec72.dev";
export const SPEC72_API_KEY_HEADER = "X-Spec72-Key";
export const SPEC72_PAYMENT_HEADER = "PAYMENT-SIGNATURE";
export const SPEC72_DEFAULT_TIMEOUT_MS = 30_000;

export const SPEC72_ENDPOINTS = {
  payGuard: "/api/a2a/pay-guard",
  txCheck: "/api/a2a/tx-check",
  addressRisk: "/api/a2a/address-risk",
  tokenRisk: "/api/a2a/token-risk",
  promptFirewall: "/api/a2a/prompt-firewall",
} as const;
