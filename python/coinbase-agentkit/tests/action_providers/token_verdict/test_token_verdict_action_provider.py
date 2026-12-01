"""Tests for the token verdict action provider."""

import json
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from urllib.parse import parse_qs, urlparse

import pytest

from coinbase_agentkit.action_providers.token_verdict.token_verdict_action_provider import (
    DEFAULT_TOKEN_VERDICT_API_URL,
    token_verdict_action_provider,
)
from coinbase_agentkit.network import Network

MODULE = "coinbase_agentkit.action_providers.token_verdict.token_verdict_action_provider"
AERO = "0x940181a94A35A4569E4529A3CDfB74e38FD98631"


def _response(status, body):
    """Build a mock HTTP response."""
    r = MagicMock()
    r.status_code = status
    r.ok = 200 <= status < 300
    r.text = json.dumps(body)
    return r


@pytest.fixture
def wallet():
    """Mock EVM wallet provider."""
    w = MagicMock()
    w.to_signer.return_value = MagicMock()
    return w


@pytest.fixture
def session():
    """Patch the x402 requests session."""
    with (
        patch(f"{MODULE}.x402_requests") as x402_requests,
        patch(f"{MODULE}.register_exact_evm_client"),
        patch(f"{MODULE}.EthAccountSigner"),
    ):
        s = MagicMock()
        x402_requests.return_value = s
        yield s


def test_supports_base_mainnet_only():
    """Only Base mainnet is supported."""
    p = token_verdict_action_provider()
    assert p.supports_network(Network(protocol_family="evm", network_id="base-mainnet"))
    assert not p.supports_network(Network(protocol_family="evm", network_id="base-sepolia"))
    assert not p.supports_network(Network(protocol_family="svm", network_id="solana-mainnet"))


def test_get_token_verdict_calls_verdict(wallet, session):
    """get_token_verdict calls /verdict with the token and chain."""
    session.get.return_value = _response(200, {"grade": "B", "one_liner": "AERO can be sold."})
    out = json.loads(
        token_verdict_action_provider().get_token_verdict(
            wallet, {"token_address": AERO, "chain": "base"}
        )
    )
    assert out["success"] is True and out["grade"] == "B"
    url = urlparse(session.get.call_args[0][0])
    assert f"{url.scheme}://{url.netloc}{url.path}" == f"{DEFAULT_TOKEN_VERDICT_API_URL}/verdict"
    assert parse_qs(url.query) == {"tokenAddress": [AERO], "chain": ["base"]}


def test_vet_token_calls_vet(wallet, session):
    """vet_token calls /vet with address and chain."""
    session.get.return_value = _response(200, {"verdict": "clear"})
    out = json.loads(
        token_verdict_action_provider().vet_token(wallet, {"token_address": AERO, "chain": "base"})
    )
    assert out["verdict"] == "clear"
    url = urlparse(session.get.call_args[0][0])
    assert url.path == "/vet" and parse_qs(url.query)["address"] == [AERO]


def test_spend_cap_and_base_only_policy(wallet):
    """Spend is capped and only Base requirements are paid."""
    client = MagicMock()
    with (
        patch(f"{MODULE}.x402ClientSync", return_value=client),
        patch(f"{MODULE}.register_exact_evm_client"),
        patch(f"{MODULE}.EthAccountSigner"),
    ):
        token_verdict_action_provider(max_payment_usdc=0.02)._create_client(wallet)
    client.set_spend_controls.assert_called_once_with({"max_amount_per_payment": 0.02})
    policy = client.register_policy.call_args[0][0]
    reqs = [SimpleNamespace(network="eip155:8453"), SimpleNamespace(network="eip155:1")]
    assert policy(2, reqs) == [reqs[0]]


def test_invalid_address_is_rejected_without_paying(wallet, session):
    """An invalid address is rejected before any payment."""
    out = token_verdict_action_provider().get_token_verdict(
        wallet, {"token_address": "0x" + "z" * 40, "chain": "base"}
    )
    assert "not a valid EVM token address" in out
    session.get.assert_not_called()


def test_solana_mint(wallet, session):
    """A Solana mint is accepted."""
    session.get.return_value = _response(200, {"grade": "A"})
    mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"
    token_verdict_action_provider().get_token_verdict(
        wallet, {"token_address": mint, "chain": "solana"}
    )
    assert parse_qs(urlparse(session.get.call_args[0][0]).query)["chain"] == ["solana"]


def test_not_found(wallet, session):
    """A 404 is reported as no data."""
    session.get.return_value = _response(404, {"error": "not_found"})
    out = json.loads(
        token_verdict_action_provider().get_token_verdict(
            wallet, {"token_address": AERO, "chain": "base"}
        )
    )
    assert out["success"] is False


def test_request_error(wallet, session):
    """A thrown error is returned as a message."""
    session.get.side_effect = RuntimeError("network down")
    out = token_verdict_action_provider().get_token_verdict(
        wallet, {"token_address": AERO, "chain": "base"}
    )
    assert "network down" in out


def test_custom_api_url(wallet, session):
    """A custom API URL is used."""
    session.get.return_value = _response(200, {"grade": "A"})
    token_verdict_action_provider(api_url="https://example.com/").get_token_verdict(
        wallet, {"token_address": AERO, "chain": "base"}
    )
    assert session.get.call_args[0][0].startswith("https://example.com/verdict?")


def test_invalid_cap():
    """A negative cap is rejected."""
    with pytest.raises(ValueError):
        token_verdict_action_provider(max_payment_usdc=-1)
