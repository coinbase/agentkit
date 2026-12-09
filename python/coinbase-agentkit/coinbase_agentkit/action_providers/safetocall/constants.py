"""Constants for the SafeToCall action provider."""

DEFAULT_API_URL = "https://safetocall.xyz"
DEFAULT_MAX_PAYMENT_USDC = 0.05
DEFAULT_TIMEOUT_SECONDS = 30.0
MAX_DAYS = 365
MAX_EVIDENCE = 8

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
