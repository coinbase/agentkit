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

# USDC on Base — the asset the x402 challenge is priced in.
USDC_BASE_ADDRESS = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
