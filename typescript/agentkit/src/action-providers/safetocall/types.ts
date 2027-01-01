import { SAFETOCALL_VERDICTS } from "./constants";

/**
 * Verdict values returned by the SafeToCall API.
 */
export type SafeToCallVerdict = (typeof SAFETOCALL_VERDICTS)[number];

/**
 * One evidence link in a SafeToCall answer: `{label, what, url}` with `label === what` (the server
 * sends both; answers made before 2026-12-09 carry only `what`). The action output normalizes each
 * entry to `{label, what, url}`, reading `label` first and then `what`.
 */
export interface SafeToCallEvidence {
  [key: string]: unknown;
  label?: string;
  what?: string;
  url?: string;
}

/**
 * A fact the service could not determine (that field is null in the answer), with the reason.
 */
export interface SafeToCallUnknown {
  [key: string]: unknown;
  field: string;
  reason: string;
}

/**
 * EIP-191 signature block, added last over the rest of the answer. Check it with
 * `GET /v1/verify?message=<message>&signature=<signature>` or `POST /v1/verify` with the whole
 * answer; the signer address is also at `GET /v1/signer`.
 */
export interface SafeToCallSignature {
  scheme: "EIP-191 personal_sign";
  signer: string;
  /** Canonical JSON: address, block, chain_id, response_sha256, schema, service, signed_at, verdict. */
  message: string;
  signature: string;
  verify: string;
}

/**
 * Token section of an answer (ERC-20 only; null or absent otherwise).
 */
export interface SafeToCallToken {
  [key: string]: unknown;
  /** True only if simulation, owner-power and LP checks all passed. */
  checks_passed: boolean;
  checks_not_passed: string[];
}

/**
 * Answer of `GET /v1/contract/{chain_id}/{address}` (schema `safetocall/v0.2`).
 * Untrusted: only the fields in answerFields.ts reach the action output, cleaned and bounded.
 */
export interface SafeToCallAnswer {
  [key: string]: unknown;
  schema?: string;
  verdict?: string | null;
  reason?: string | null;
  checked_at_block?: number | null;
  evidence?: SafeToCallEvidence[];
  verdict_signals?: string[];
  unknowns?: SafeToCallUnknown[];
  /** What this answer did NOT check. Mandatory and never empty; without it the answer is malformed. */
  not_checked?: string[];
  pending_changes?: { [key: string]: unknown; operations?: Array<Record<string, unknown>> };
  token?: SafeToCallToken | null;
  billing?: { [key: string]: unknown; tier: "x402" | "free" | "internal" };
  signature?: SafeToCallSignature;
  flags?: Record<string, boolean | null>;
}

/**
 * The request an answer belongs to.
 */
export interface SafeToCallRequest {
  /** EVM chain id */
  chainId: number;
  /** Contract address */
  address: string;
  /** Look-back window in days, if given */
  days?: number;
}

/**
 * x402 payment requirements returned with HTTP 402.
 */
export interface SafeToCallPaymentRequired {
  [key: string]: unknown;
  x402Version?: number;
  accepts?: Array<Record<string, unknown>>;
  error?: string;
}

/**
 * Configuration options for the SafeToCallActionProvider.
 */
export interface SafeToCallActionProviderConfig {
  /**
   * API base URL. Defaults to the SAFETOCALL_API_URL environment variable, then https://safetocall.xyz.
   * Must start with https:// (no credentials, query or fragment); the constructor throws otherwise.
   */
  apiBaseUrl?: string;

  /**
   * Fetch implementation used for requests. Pass an x402-capable fetch (for example one built with
   * `wrapFetchWithPayment` from `@x402/fetch`) to pay with a signer other than the agent wallet. It is called with
   * `redirect: "manual"`; redirects are never followed and responses are size-limited.
   */
  fetch?: typeof fetch;

  /**
   * Pay for each check from the agent wallet over x402 (USDC), capped by `maxPaymentUsdc`.
   * Only USDC on Base to SafeToCall's receiving address is ever signed, whatever the 402 answer says.
   * Defaults to false: without payment the action returns the 402 payment requirements.
   */
  payWithWallet?: boolean;

  /**
   * Per-call payment cap in USDC when `payWithWallet` is true. Defaults to 0.05.
   */
  maxPaymentUsdc?: number;

  /**
   * Sign the daily free-tier message (EIP-191, no funds move) with the agent wallet and send it in
   * the X-SafeToCall-Free header. Requires a wallet that produces plain ECDSA signatures (EOA).
   * Defaults to false.
   */
  useFreeTier?: boolean;

  /**
   * Request timeout in milliseconds. Defaults to 30000.
   */
  timeoutMs?: number;
}
