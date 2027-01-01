"""Unit tests for ChainGuardActionProvider."""

from __future__ import annotations

import json
from unittest.mock import MagicMock, patch

import pytest

from coinbase_agentkit.action_providers.chainguard import (
    ChainGuardActionProvider,
    ChainGuardConfig,
    chainguard_action_provider,
)
from coinbase_agentkit.network import Network


def test_factory_and_network_support() -> None:
    provider = chainguard_action_provider()
    assert isinstance(provider, ChainGuardActionProvider)
    assert provider.supports_network(Network(protocol_family="evm", network_id="base-mainnet")) is True
    assert provider.supports_network(Network(protocol_family="evm", network_id="ethereum-mainnet")) is False
    assert provider.supports_network(Network(protocol_family="solana", network_id="solana-mainnet")) is False


def test_free_decode_calldata_success() -> None:
    provider = chainguard_action_provider()
    mock_resp = MagicMock()
    mock_resp.ok = True
    mock_resp.json.return_value = {"function": "approve(address,uint256)", "is_unlimited_approval": True}

    with patch("requests.request", return_value=mock_resp) as req_mock:
        out = json.loads(provider.decode_calldata({"data": "0x095ea7b3" + "00" * 64}))

    assert out["success"] is True
    assert out["data"]["is_unlimited_approval"] is True
    req_mock.assert_called_once()


def test_preflight_simulate_paid_flow() -> None:
    provider = chainguard_action_provider(ChainGuardConfig(max_payment_usdc=0.05))
    wallet = MagicMock()
    mock_session = MagicMock()
    mock_resp = MagicMock()
    mock_resp.ok = True
    mock_resp.json.return_value = {"verdict": "SAFE", "risk_score": 0}
    mock_session.request.return_value = mock_resp

    with patch.object(provider, "_create_x402_session", return_value=mock_session):
        out = json.loads(
            provider.preflight_simulate(
                wallet,
                {
                    "chain": "base",
                    "from_address": "0x1111111111111111111111111111111111111111",
                    "to": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
                    "data": "0x",
                    "value": "0x0",
                },
            )
        )

    assert out["success"] is True
    assert out["data"]["verdict"] == "SAFE"
    mock_session.request.assert_called_once()
    _, kwargs = mock_session.request.call_args
    assert kwargs["method"] == "POST"
    assert kwargs["url"].endswith("/v1/preflight")
    assert kwargs["json"]["from"] == "0x1111111111111111111111111111111111111111"


def test_token_audit_and_sandbox_eval_paid_flows() -> None:
    provider = chainguard_action_provider()
    wallet = MagicMock()
    mock_session = MagicMock()
    mock_resp = MagicMock()
    mock_resp.ok = True
    mock_resp.json.return_value = {"ok": True, "result": 42.5}
    mock_session.request.return_value = mock_resp

    with patch.object(provider, "_create_x402_session", return_value=mock_session):
        out1 = json.loads(
            provider.token_audit(
                wallet,
                {"chain": "base", "address": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"},
            )
        )
        out2 = json.loads(provider.sandbox_eval(wallet, {"code": "result = 40 + 2.5"}))

    assert out1["success"] is True
    assert out2["success"] is True
    assert out2["data"]["result"] == 42.5


def test_invalid_spend_cap_rejected() -> None:
    with pytest.raises(Exception):
        ChainGuardConfig(max_payment_usdc=-1.0)
