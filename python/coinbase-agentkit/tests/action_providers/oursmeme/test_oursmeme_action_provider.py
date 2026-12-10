"""Unit tests for OursMemeActionProvider."""

import json
from unittest.mock import MagicMock, patch

from coinbase_agentkit.action_providers.oursmeme.oursmeme_action_provider import (
    oursmeme_action_provider,
)
from coinbase_agentkit.network import Network
from coinbase_agentkit.wallet_providers import EvmWalletProvider

MOCK_WALLET = "0x1111111111111111111111111111111111111111"
MOCK_MARKET = "0xd1b0c9a30d23c7abfb1e88dfa5a9cf31e12a6ba2"


def test_supports_network() -> None:
    """Test BNB Smart Chain Mainnet (56) and Testnet (97) network checks."""
    provider = oursmeme_action_provider()
    assert provider.supports_network(Network(protocol_family="evm", chain_id="56")) is True
    assert provider.supports_network(Network(protocol_family="evm", chain_id="97")) is True
    assert (
        provider.supports_network(Network(protocol_family="evm", network_id="bsc-mainnet")) is True
    )
    assert provider.supports_network(Network(protocol_family="evm", chain_id="1")) is False
    assert provider.supports_network(Network(protocol_family="svm", chain_id="56")) is False


def test_list_markets_with_oi_fee_hint() -> None:
    """Test listing markets computes 0.02% (2 bps) OI-balancing fee side accurately."""
    mock_api_response = {
        "code": 0,
        "data": {
            "total": 2,
            "markets": [
                {"sym": "BTC1", "under": "BTC", "longPct": 30.0, "address": MOCK_MARKET},
                {"sym": "XAU1", "under": "XAU", "longPct": 75.0, "address": MOCK_MARKET},
            ],
        },
    }

    with patch("requests.post") as mock_post:
        mock_post.return_value.ok = True
        mock_post.return_value.json.return_value = mock_api_response

        raw = oursmeme_action_provider("https://devapi.ours.meme").list_markets({"under": "BTC"})
        parsed = json.loads(raw)

        assert parsed["success"] is True
        assert parsed["markets"][0]["oi_fee_hint"]["minority_open_side"] == "long"
        assert parsed["markets"][0]["oi_fee_hint"]["minority_open_fee_bps"] == 2.0
        assert parsed["markets"][1]["oi_fee_hint"]["minority_open_side"] == "short"


def test_open_position_executes_unsigned_steps() -> None:
    """Test opening a position broadcasts returned EVM steps sequentially via EvmWalletProvider."""
    mock_api_response = {
        "code": 0,
        "data": {
            "summary": "Market long BTC",
            "steps": [
                {
                    "step": 1,
                    "description": "Approve USDC",
                    "to": "0x1779d6e43F77d3079f79Ab02B1a54177235391D3",
                    "data": "0x095ea7b3",
                    "value": "0",
                },
                {
                    "step": 2,
                    "description": "Open long BTC",
                    "to": "0xb217366D33cA8d58becc4BFb1dbfaCeAaBd16c4b",
                    "data": "0xac9650d8",
                    "value": "2190000000000000",
                    "maxGasPriceWei": "500000000",
                },
            ],
        },
    }

    wallet = MagicMock(spec=EvmWalletProvider)
    wallet.get_address.return_value = MOCK_WALLET
    wallet.send_transaction.side_effect = ["0xhash1", "0xhash2"]

    with patch("requests.post") as mock_post:
        mock_post.return_value.ok = True
        mock_post.return_value.json.return_value = mock_api_response

        raw = oursmeme_action_provider("https://devapi.ours.meme").open_position(
            wallet,
            {
                "market": MOCK_MARKET,
                "side": "long",
                "collateral_usdc": 50.0,
                "leverage": 5.0,
            },
        )
        parsed = json.loads(raw)

        assert parsed["success"] is True
        assert parsed["mode"] == "executed"
        assert len(parsed["transactions"]) == 2
        assert parsed["transactions"][0]["tx_hash"] == "0xhash1"
        assert parsed["transactions"][1]["tx_hash"] == "0xhash2"
        assert wallet.send_transaction.call_count == 2
        assert wallet.wait_for_transaction_receipt.call_count == 2


def test_open_position_dry_run_skips_broadcast() -> None:
    """Test dry_run=True returns unsigned calldata without broadcasting."""
    mock_api_response = {
        "code": 0,
        "data": {
            "summary": "Market short XAU",
            "steps": [
                {
                    "step": 1,
                    "description": "Open short XAU",
                    "to": "0xb217366D33cA8d58becc4BFb1dbfaCeAaBd16c4b",
                    "data": "0xac9650d8",
                    "value": "2190000000000000",
                }
            ],
        },
    }

    wallet = MagicMock(spec=EvmWalletProvider)
    wallet.get_address.return_value = MOCK_WALLET

    with patch("requests.post") as mock_post:
        mock_post.return_value.ok = True
        mock_post.return_value.json.return_value = mock_api_response

        raw = oursmeme_action_provider("https://devapi.ours.meme").open_position(
            wallet,
            {
                "market": "XAU",
                "side": "short",
                "collateral_usdc": 100.0,
                "leverage": 10.0,
                "dry_run": True,
            },
        )
        parsed = json.loads(raw)

        assert parsed["success"] is True
        assert parsed["mode"] == "dry_run"
        assert wallet.send_transaction.call_count == 0


def test_deposit_lp_requires_usdc_or_tokens() -> None:
    """Test deposit_lp returns validation error when neither usdc nor tokens is passed."""
    wallet = MagicMock(spec=EvmWalletProvider)
    wallet.get_address.return_value = MOCK_WALLET

    raw = oursmeme_action_provider().deposit_lp(wallet, {"market": MOCK_MARKET})
    parsed = json.loads(raw)

    assert parsed["success"] is False
    assert "usdc" in parsed["error"]
