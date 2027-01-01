"""Constants for the SafeToCall action provider."""

DEFAULT_API_URL = "https://safetocall.xyz"
DEFAULT_MAX_PAYMENT_USDC = 0.05
DEFAULT_TIMEOUT_SECONDS = 30.0
MAX_DAYS = 365
MAX_EVIDENCE = 8

# Largest response body read, in bytes (any status). Full answers are about 10 to 40 KB; reading
# stops at this limit and there is no verdict.
MAX_RESPONSE_BYTES = 1_048_576
# Largest PAYMENT-REQUIRED header decoded, in characters.
MAX_HEADER_CHARS = 65_536

# Most items shown of each list of texts (not_checked, unknowns, verdict_signals, ...), of queued
# calls and of payment options. The number left out is shown next to the list.
MAX_LIST_ITEMS = 40
MAX_OPERATIONS = 10
MAX_PAYMENT_OPTIONS = 10
# Longest reason, other text (one not_checked item, one signal, one error text) and exception
# message shown, in characters.
MAX_REASON_LENGTH = 1000
MAX_TEXT_LENGTH = 500
MAX_ERROR_LENGTH = 500

# The only payment made with pay_with_wallet: USDC on Base to SafeToCall's receiving address. Never
# read from the 402 answer, also with a custom API base URL. Networks are by x402 version.
PAYMENT_ASSET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
PAYMENT_RECIPIENT = "0x00c8dB9fa4CD4775CfB7B8A0EEec28e9e714574d"
PAYMENT_NETWORKS = {1: "base", 2: "eip155:8453"}

FREE_TIER_HEADER = "X-SafeToCall-Free"
FREE_TIER_MESSAGE_PREFIX = "SafeToCall free tier"

SCHEMA = "safetocall/v0.2"

# The only verdict values. Anything else (including the word "safe") is unrecognized and is never
# treated as no_flags_found.
VERDICTS = ("no_flags_found", "caution", "stop")

VERDICT_MEANING = {
    "no_flags_found": (
        "None of the listed checks raised a warning signal. This is not an audit and does not "
        "cover phishing, malware or logic bugs."
    ),
    "caution": "At least one listed check raised a warning signal (see verdict_signals and reason).",
    "stop": (
        "A listed check found a strong warning signal: a code or control change queued to execute "
        "within 48 hours (or executable now), a code change in the last 24 hours, or unverified "
        "source code on an upgradeable contract (see verdict_signals and reason)."
    ),
}
