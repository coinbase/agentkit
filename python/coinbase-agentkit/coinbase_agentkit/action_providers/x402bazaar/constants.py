"""Constants for the x402 Bazaar action provider."""

# Base URL for the x402 Bazaar API.
API_BASE_URL = "https://402.com.tr/api/x402"

# token-verdict endpoint + token query param, per token chain. Every chain's
# verdict settles in USDC on Base, so the EVM paid path covers all of them.
CHAIN_ENDPOINTS = {
    "base": ("token-verdict", "address"),
    "arbitrum": ("arb-token-verdict", "address"),
    "ethereum": ("eth-token-verdict", "address"),
    "optimism": ("op-token-verdict", "address"),
    "bsc": ("bsc-token-verdict", "address"),
    "polygon": ("polygon-token-verdict", "address"),
    "avalanche": ("avax-token-verdict", "address"),
    "linea": ("linea-token-verdict", "address"),
    "unichain": ("unichain-token-verdict", "address"),
    "sonic": ("sonic-token-verdict", "address"),
    "scroll": ("scroll-token-verdict", "address"),
    "berachain": ("bera-token-verdict", "address"),
    "worldchain": ("world-token-verdict", "address"),
    "solana": ("sol-token-verdict", "mint"),
}

# Base token-verdict endpoint (kept for back-compat).
TOKEN_VERDICT_URL = f"{API_BASE_URL}/token-verdict"

# Agent wallet networks this provider activates on. Token screening itself works
# for tokens on every chain in CHAIN_ENDPOINTS via the `chain` input regardless.
SUPPORTED_NETWORKS = ["base-mainnet", "arbitrum-mainnet"]

# The only payment this provider signs: USDC on Base mainnet, to the x402 Bazaar payout
# address, for at most $0.03. A 402 challenge that asks for anything else is refused
# before signing.
PAYMENT_NETWORK = "eip155:8453"
USDC_BASE_ADDRESS = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
PAYMENT_RECIPIENT = "0x973A31858f4D2125f48C880542DA11a2796f12D6"

# Per-call spend cap in atomic USDC units (6 decimals): 30000 = $0.03.
MAX_PAYMENT_ATOMIC = 30_000

# Seconds to wait for the connection, and for each read.
REQUEST_TIMEOUT_SECONDS = 60

# Largest response body that is read. A full verdict is a few kilobytes.
MAX_RESPONSE_BYTES = 262_144

# Limits for the text that reaches the model.
MAX_TEXT_LENGTH = 300
MAX_REASONS = 10
