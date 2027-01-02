/**
 * Configuration options for Spec72ActionProvider.
 */
export interface Spec72ActionProviderConfig {
  /**
   * Optional prepaid Spec72 API key (sent as X-Spec72-Key ONLY to https://spec72.dev).
   * Omit to use pay-per-call via x402, no signup.
   */
  apiKey?: string;

  /**
   * Spec72 API base URL, pinned to https://spec72.dev (the default).
   * Custom hosts, including subdomains of spec72.dev, are rejected; the constructor throws otherwise.
   */
  baseUrl?: string;

  /**
   * Optional HTTP request timeout in milliseconds (defaults to 30000).
   */
  timeoutMs?: number;

  /**
   * Legacy option retained for configuration compatibility.
   * It does not enable custom hosts: baseUrl is pinned to https://spec72.dev.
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
