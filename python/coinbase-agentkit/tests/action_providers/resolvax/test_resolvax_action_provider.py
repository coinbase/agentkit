"""Tests for the ResolvaX action provider."""

import json
from unittest.mock import Mock, patch

import pytest
from web3 import Web3

from coinbase_agentkit.action_providers.erc20.constants import ERC20_ABI
from coinbase_agentkit.action_providers.resolvax.constants import (
    DEFAULT_TIMEOUT_SECONDS,
    RESOLVAX_DEFAULT_API_URL,
    RESOLVAX_OFFICIAL_WALLET,
    USDC_ADDRESSES_BY_NETWORK,
)
from coinbase_agentkit.action_providers.resolvax.resolvax_action_provider import (
    ResolvaXActionProvider,
    resolvax_action_provider,
)
from coinbase_agentkit.action_providers.resolvax.schemas import (
    ExerciseGeneratorSchema,
    FinancialMathSchema,
    LatexConverterSchema,
    MathEvaluatorSchema,
    MathOcrSchema,
    MathSolveSchema,
)
from coinbase_agentkit.network import Network

from .conftest import MOCK_TX_HASH


def _expected_usdc_transfer_data(network_id: str, atomic_amount: int) -> tuple[str, str]:
    """Build expected checksum USDC address and encoded transfer calldata."""
    w3 = Web3()
    checksum_usdc = w3.to_checksum_address(USDC_ADDRESSES_BY_NETWORK[network_id])
    checksum_recipient = w3.to_checksum_address(RESOLVAX_OFFICIAL_WALLET)
    contract = w3.eth.contract(address=checksum_usdc, abi=ERC20_ABI)
    data = contract.encode_abi("transfer", [checksum_recipient, atomic_amount])
    return checksum_usdc, data


def test_provider_factory_and_actions_registration(mock_wallet):
    """Test factory creation and registration of all 6 ResolvaX actions."""
    provider = resolvax_action_provider()
    assert isinstance(provider, ResolvaXActionProvider)

    actions = provider.get_actions(mock_wallet)
    action_names = {action.name for action in actions}
    assert action_names == {
        "ResolvaXActionProvider_solve_math",
        "ResolvaXActionProvider_convert_latex",
        "ResolvaXActionProvider_calculate_finance",
        "ResolvaXActionProvider_generate_exercise",
        "ResolvaXActionProvider_evaluate_math",
        "ResolvaXActionProvider_ocr_math",
    }


def test_schemas_validation():
    """Test Pydantic input schemas for valid and invalid inputs."""
    math_schema = MathSolveSchema(expression="2*x + 4 = 10")
    assert math_schema.operation == "solve"
    assert math_schema.variable == "x"

    latex_schema = LatexConverterSchema(input_text="x^2 + 1")
    assert latex_schema.display_mode == "inline"

    finance_schema = FinancialMathSchema(
        calculation_type="compound_interest",
        principal=1000.0,
        rate=0.02,
        periods=12,
    )
    assert finance_schema.periods == 12

    exercise_schema = ExerciseGeneratorSchema(topic="quadratic_equations")
    assert exercise_schema.difficulty == "medium"
    assert exercise_schema.grade_level == "EF09"

    eval_schema = MathEvaluatorSchema(candidate_answer="x + 1", expected_answer="1 + x")
    assert eval_schema.variable == "x"

    ocr_schema = MathOcrSchema(image_base64="ZmFrZV9pbWFnZQ==")
    assert ocr_schema.image_base64 == "ZmFrZV9pbWFnZQ=="

    with pytest.raises(ValueError):
        MathSolveSchema()
    with pytest.raises(ValueError):
        FinancialMathSchema(calculation_type="price_table")


@pytest.mark.parametrize(
    ("method_name", "args", "expected_path", "expected_atomic_amount"),
    [
        (
            "solve_math",
            {"expression": "3*x - 6 = 12", "operation": "solve", "variable": "x"},
            "/math/solve",
            1000,
        ),
        (
            "convert_latex",
            {"input_text": "sqrt(x^2 + 1)", "display_mode": "block"},
            "/math/latex",
            1000,
        ),
        (
            "calculate_finance",
            {
                "calculation_type": "price_table",
                "principal": 10000.0,
                "rate": 0.015,
                "periods": 12,
            },
            "/finance/calculate",
            1000,
        ),
        (
            "generate_exercise",
            {"topic": "quadratic_equations", "difficulty": "hard", "grade_level": "EM01"},
            "/math/generate",
            5000,
        ),
        (
            "evaluate_math",
            {"candidate_answer": "2*x + 2", "expected_answer": "2*(x + 1)", "variable": "x"},
            "/math/evaluate",
            5000,
        ),
        (
            "ocr_math",
            {"image_base64": "ZmFrZV9iYXNlNjQ="},
            "/math/ocr",
            10000,
        ),
    ],
)
def test_all_actions_success(
    mock_wallet,
    method_name,
    args,
    expected_path,
    expected_atomic_amount,
):
    """Test successful Base USDC settlement and API call for each ResolvaX action."""
    provider = resolvax_action_provider()
    expected_payload = {"success": True, "result": "ok"}

    mock_response = Mock()
    mock_response.status_code = 200
    mock_response.json.return_value = expected_payload

    expected_usdc, expected_data = _expected_usdc_transfer_data(
        "base-mainnet",
        expected_atomic_amount,
    )

    with patch(
        "coinbase_agentkit.action_providers.resolvax.resolvax_action_provider.requests.post",
        return_value=mock_response,
    ) as mock_post:
        result = getattr(provider, method_name)(mock_wallet, args)

    assert json.loads(result) == expected_payload
    mock_wallet.send_transaction.assert_called_once_with(
        {
            "to": expected_usdc,
            "data": expected_data,
        }
    )
    mock_wallet.wait_for_transaction_receipt.assert_called_once_with(MOCK_TX_HASH)
    mock_post.assert_called_once_with(
        f"{RESOLVAX_DEFAULT_API_URL}{expected_path}",
        json=args,
        headers={
            "Content-Type": "application/json",
            "x-402-payment-hash": MOCK_TX_HASH,
        },
        timeout=DEFAULT_TIMEOUT_SECONDS,
    )


def test_http_402_payment_required(mock_wallet):
    """Test handling of HTTP 402 Payment Required response."""
    provider = resolvax_action_provider()
    mock_response = Mock()
    mock_response.status_code = 402
    mock_response.text = "Insufficient USDC payment"

    with patch(
        "coinbase_agentkit.action_providers.resolvax.resolvax_action_provider.requests.post",
        return_value=mock_response,
    ):
        result = provider.solve_math(mock_wallet, {"expression": "x + 1 = 2"})

    assert "HTTP 402 Payment Required" in result


def test_http_503_unavailable(mock_wallet):
    """Test handling of HTTP 503 Service Unavailable response."""
    provider = resolvax_action_provider()
    mock_response = Mock()
    mock_response.status_code = 503
    mock_response.text = "Maintenance"

    with patch(
        "coinbase_agentkit.action_providers.resolvax.resolvax_action_provider.requests.post",
        return_value=mock_response,
    ):
        result = provider.solve_math(mock_wallet, {"expression": "x + 1 = 2"})

    assert "HTTP 503" in result


def test_http_generic_error(mock_wallet):
    """Test handling of unexpected HTTP error status."""
    provider = resolvax_action_provider()
    mock_response = Mock()
    mock_response.status_code = 500
    mock_response.text = "Internal server error"

    with patch(
        "coinbase_agentkit.action_providers.resolvax.resolvax_action_provider.requests.post",
        return_value=mock_response,
    ):
        result = provider.solve_math(mock_wallet, {"expression": "x + 1 = 2"})

    assert "HTTP 500 error" in result


def test_network_connection_error(mock_wallet):
    """Test handling of network exceptions during HTTP request."""
    provider = resolvax_action_provider()

    with patch(
        "coinbase_agentkit.action_providers.resolvax.resolvax_action_provider.requests.post",
        side_effect=ConnectionError("connection refused"),
    ):
        result = provider.solve_math(mock_wallet, {"expression": "x + 1 = 2"})

    assert "Error connecting to ResolvaX" in result


def test_usdc_transfer_failure(mock_wallet):
    """Test handling of wallet transaction failure before HTTP request."""
    provider = resolvax_action_provider()
    mock_wallet.send_transaction.side_effect = RuntimeError("insufficient funds")

    with patch(
        "coinbase_agentkit.action_providers.resolvax.resolvax_action_provider.requests.post"
    ) as mock_post:
        result = provider.solve_math(mock_wallet, {"expression": "x + 1 = 2"})

    assert "Error transferring 0.001 USDC on Base" in result
    mock_post.assert_not_called()


def test_unsupported_network_payment(mock_wallet):
    """Test error returned when wallet is on an unsupported network."""
    provider = resolvax_action_provider()
    mock_wallet.get_network.return_value = Network(
        protocol_family="evm",
        network_id="ethereum-mainnet",
        chain_id="1",
    )

    with patch(
        "coinbase_agentkit.action_providers.resolvax.resolvax_action_provider.requests.post"
    ) as mock_post:
        result = provider.solve_math(mock_wallet, {"expression": "x + 1 = 2"})

    assert "Unsupported network 'ethereum-mainnet'" in result
    mock_post.assert_not_called()


def test_invalid_arguments_returns_error(mock_wallet):
    """Test graceful error string on invalid action arguments."""
    provider = resolvax_action_provider()
    result = provider.solve_math(mock_wallet, {})
    assert "Error validating arguments" in result


@pytest.mark.parametrize(
    ("network", "expected"),
    [
        (Network(protocol_family="evm", network_id="base-mainnet"), True),
        (Network(protocol_family="evm", network_id="base-sepolia"), True),
        (Network(protocol_family="evm", network_id="ethereum-mainnet"), False),
        (Network(protocol_family="svm", network_id="solana-mainnet"), False),
    ],
)
def test_supports_network(network, expected):
    """Test network support checks for ResolvaX action provider."""
    provider = resolvax_action_provider()
    assert provider.supports_network(network) is expected
