"""Constants for the ResolvaX action provider."""

RESOLVAX_DEFAULT_API_URL = "https://resolvax.com.br/api/v1/agent"
RESOLVAX_OFFICIAL_WALLET = "0x93dd815bc8d9a6e299d936986c5ee7dc3f267fee"
DEFAULT_TIMEOUT_SECONDS = 20
USDC_DECIMALS = 6

SUPPORTED_NETWORKS = [
    "base-mainnet",
    "base-sepolia",
]

USDC_ADDRESSES_BY_NETWORK = {
    "base-mainnet": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    "base-sepolia": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
}
