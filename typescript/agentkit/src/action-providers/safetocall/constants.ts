/**
 * Default SafeToCall API base URL. Can be overridden with the `apiBaseUrl` config option or the
 * `SAFETOCALL_API_URL` environment variable.
 */
export const SAFETOCALL_DEFAULT_API_URL = "https://safetocall.xyz";

/**
 * Default look-back window, in days, for recent code changes.
 */
export const SAFETOCALL_DEFAULT_DAYS = 7;

/**
 * Largest look-back window accepted by the API.
 */
export const SAFETOCALL_MAX_DAYS = 365;

/**
 * Default per-call payment cap in USDC when paying with the wallet over x402.
 * The API price at the time of writing is 0.02 USDC per check.
 */
export const SAFETOCALL_DEFAULT_MAX_PAYMENT_USDC = 0.05;

/**
 * Default request timeout in milliseconds.
 */
export const SAFETOCALL_DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Request header that carries a free-tier signature.
 * Format: `<address>:<YYYY-MM-DD>:<EIP-191 signature>`.
 */
export const SAFETOCALL_FREE_TIER_HEADER = "X-SafeToCall-Free";

/**
 * Prefix of the message signed (EIP-191 personal_sign) for the free tier.
 * Full message: `SafeToCall free tier|<checksummed address>|<YYYY-MM-DD>`.
 */
export const SAFETOCALL_FREE_TIER_MESSAGE_PREFIX = "SafeToCall free tier";

/**
 * Answer schema implemented by this provider.
 */
export const SAFETOCALL_SCHEMA_VERSION = "safetocall/v0.2";

/**
 * Verdict values returned by the API. Any other value is unrecognized and never treated as
 * no_flags_found (see `normalizeVerdict` in utils.ts).
 */
export const SAFETOCALL_VERDICTS = ["no_flags_found", "caution", "stop"] as const;

/**
 * Maximum number of evidence links included in the action output.
 */
export const SAFETOCALL_MAX_EVIDENCE = 8;

/**
 * Largest response body read, in bytes (any status). Full answers are about 10 to 40 KB; reading
 * stops at this limit and there is no verdict.
 */
export const SAFETOCALL_MAX_RESPONSE_BYTES = 1_048_576;

/**
 * Largest PAYMENT-REQUIRED header decoded, in characters.
 */
export const SAFETOCALL_MAX_HEADER_CHARS = 65_536;

/**
 * Most items shown of each list of texts (not_checked, unknowns, verdict_signals, ...). The number
 * left out is shown next to the list.
 */
export const SAFETOCALL_MAX_LIST_ITEMS = 40;

/**
 * Most queued calls shown of each list in pending_changes.
 */
export const SAFETOCALL_MAX_OPERATIONS = 10;

/**
 * Most payment options shown of a 402 answer.
 */
export const SAFETOCALL_MAX_PAYMENT_OPTIONS = 10;

/**
 * Longest reason shown, in characters.
 */
export const SAFETOCALL_MAX_REASON_LENGTH = 1000;

/**
 * Longest other text shown (one not_checked item, one signal, one error text), in characters.
 */
export const SAFETOCALL_MAX_TEXT_LENGTH = 500;

/**
 * Longest exception message shown, in characters.
 */
export const SAFETOCALL_MAX_ERROR_LENGTH = 500;

/**
 * The only asset paid with payWithWallet: USDC on Base. Never read from the 402 answer.
 */
export const SAFETOCALL_PAYMENT_ASSET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

/**
 * The only recipient paid with payWithWallet: SafeToCall's receiving address on Base. Never read from
 * the 402 answer, also with a custom API base URL.
 */
export const SAFETOCALL_PAYMENT_RECIPIENT = "0x00c8dB9fa4CD4775CfB7B8A0EEec28e9e714574d";

/**
 * The only network paid on with payWithWallet (Base), by x402 version.
 */
export const SAFETOCALL_PAYMENT_NETWORKS: Record<number, string> = {
  1: "base",
  2: "eip155:8453",
};

/**
 * Plain-language meaning of each verdict, included in the action output.
 */
export const SAFETOCALL_VERDICT_MEANING: Record<(typeof SAFETOCALL_VERDICTS)[number], string> = {
  no_flags_found:
    "None of the listed checks raised a warning signal. This is not an audit and does not cover phishing, malware or logic bugs.",
  caution: "At least one listed check raised a warning signal (see verdict_signals and reason).",
  stop: "A listed check found a strong warning signal: a code or control change queued to execute within 48 hours (or executable now), a code change in the last 24 hours, unverified source code on an upgradeable contract, or (tokens) a simulated sell or transfer that fails or is taxed heavily (see verdict_signals and reason).",
};
