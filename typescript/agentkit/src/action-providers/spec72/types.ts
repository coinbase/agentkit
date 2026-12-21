/**
 * Configuration options for Spec72ActionProvider.
 */
export interface Spec72ActionProviderConfig {
  /**
   * Optional prepaid Spec72 API key (sent as X-Spec72-Key ONLY to https://spec72.dev
   * or https://*.spec72.dev unless allowUnsafeCustomHostKey is explicitly enabled).
   * Not required for free-tier calls (token_risk / prompt_firewall: 5 free/day per IP)
   * or x402 v2 pay-per-call settlement.
   */
  apiKey?: string;

  /**
   * Optional override for the Spec72 API base URL (defaults to https://spec72.dev).
   */
  baseUrl?: string;

  /**
   * Optional HTTP request timeout in milliseconds (defaults to 30000).
   */
  timeoutMs?: number;

  /**
   * Test-only opt-in to allow sending X-Spec72-Key to a non-spec72.dev custom baseUrl.
   * Defaults to false.
   */
  allowUnsafeCustomHostKey?: boolean;
}

/**
 * Decoded x402 v2 payment requirements returned on HTTP 402.
 */
export interface Spec72PaymentRequired {
  status: 402;
  paymentRequired: true;
  endpoint: string;
  message: string;
  x402: unknown;
}
