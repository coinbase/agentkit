import json
from unittest.mock import patch

from coinbase_agentkit.action_providers.unitx.unitx_action_provider import unitx_action_provider


def test_unitx_prove_base_stock_portfolio_success() -> None:
    """Test successful Base B20 programmable stock portfolio proof call."""
    mock_payload = {"chain_id": 8453, "protocol_fee_bps": 0, "symbols": ["NVDAc", "TSLAc"]}

    with patch("requests.post") as mock_post:
        mock_post.return_value.ok = True
        mock_post.return_value.json.return_value = mock_payload

        result = unitx_action_provider().prove_base_stock_portfolio(
            {"symbols": ["NVDAc", "TSLAc"]}
        )
        parsed = json.loads(result)
        assert parsed["success"] is True
        assert parsed["data"]["chain_id"] == 8453
        mock_post.assert_called_once_with(
            "https://unitxfi.com/openai/actions/base_programmable_stock_portfolio?ch=coinbase-agentkit",
            json={"symbols": ["NVDAc", "TSLAc"]},
            timeout=25,
        )


def test_unitx_verify_python_strategy_success() -> None:
    """Test successful 15bps Python strategy verification call."""
    mock_payload = {"gate_passed": True, "l3_backtest": {"fee_bps_enforced": 15.0}}

    with patch("requests.post") as mock_post:
        mock_post.return_value.ok = True
        mock_post.return_value.json.return_value = mock_payload

        result = unitx_action_provider().verify_python_strategy(
            {"code": "def on_tick(ctx):\n    return []\n", "symbols": ["BTC"], "fee_bps": 15.0}
        )
        parsed = json.loads(result)
        assert parsed["success"] is True
        assert parsed["data"]["gate_passed"] is True


def test_unitx_http_error() -> None:
    """Test UnitX action provider HTTP error handling."""
    with patch("requests.post") as mock_post:
        mock_post.return_value.ok = False
        mock_post.return_value.status_code = 503

        result = unitx_action_provider().audit_hyperliquid_wallet(
            {"wallet_address": "0x000000000000000000000000000000000000dEaD"}
        )
        parsed = json.loads(result)
        assert parsed["success"] is False
        assert "503" in parsed["error"]
