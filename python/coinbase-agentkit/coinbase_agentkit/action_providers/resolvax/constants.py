"""Constants for the ResolvaX action provider."""

RESOLVAX_DEFAULT_API_URL = "https://resolvax.com.br/api/v1/agent"
RESOLVAX_OFFICIAL_WALLET = "0x93dd815bc8d9a6e299d936986c5ee7dc3f267fee"
DEFAULT_TIMEOUT_SECONDS = 20
DEFAULT_MAX_PAYMENT_USDC = "0.05"
USDC_DECIMALS = 6
MAX_RESPONSE_CHARS = 4000
MAX_FIELD_CHARS = 1000
MAX_ERROR_CHARS = 250

SUPPORTED_NETWORKS = [
    "base-mainnet",
    "base-sepolia",
]

USDC_ADDRESSES_BY_NETWORK = {
    "base-mainnet": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    "base-sepolia": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
}

ALLOWED_RESPONSE_FIELDS: dict[str, set[str]] = {
    "/math/solve": {
        "success",
        "input_expression",
        "operation",
        "variable",
        "result",
        "latex_result",
        "steps",
        "error",
        "engine",
        "execution_time_ms",
    },
    "/math/latex": {
        "success",
        "raw_input",
        "latex_canonical",
        "raw_latex",
        "display_mode",
        "is_valid_latex",
        "symbols_detected",
        "engine",
        "execution_time_ms",
    },
    "/finance/calculate": {
        "success",
        "calculation_type",
        "result_data",
    },
    "/math/generate": {
        "success",
        "topic",
        "difficulty",
        "problem_statement",
        "problem_latex",
        "answer_key",
        "solution_steps",
        "verification_hash",
        "execution_time_ms",
    },
    "/math/evaluate": {
        "success",
        "is_correct",
        "is_equivalent",
        "is_simplified",
        "error_type",
        "feedback",
        "candidate_latex",
        "expected_latex",
        "difference_latex",
        "execution_time_ms",
    },
    "/math/ocr": {
        "success",
        "extracted_text",
        "latex_detected",
        "confidence_score",
        "engine",
        "execution_time_ms",
    },
}
