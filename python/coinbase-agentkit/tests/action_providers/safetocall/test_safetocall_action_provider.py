"""Tests for the SafeToCall action provider (HTTP is mocked; no network)."""

import base64
import io
import json
import re
from pathlib import Path
from unittest.mock import Mock, patch

import pytest
import requests

from coinbase_agentkit.action_providers.safetocall import (
    SafeToCallConfig,
    safetocall_action_provider,
)
from coinbase_agentkit.action_providers.safetocall.utils import (
    build_check_url,
    normalize_verdict,
    parse_payment_required,
)
from coinbase_agentkit.network import Network
from coinbase_agentkit.wallet_providers.evm_wallet_provider import EvmWalletProvider

CONTRACT = "0xcA2E8f1F656CD25C01F05d0b243Ab1ecd4a8ffb6"
WALLET = "0x1111111111111111111111111111111111111111"
MODULE = "coinbase_agentkit.action_providers.safetocall.safetocall_action_provider"
# Final signed example answer (copy of the service's logs/example_answer_zksync_puh.json).
FIXTURES = Path(__file__).parent / "fixtures"

ANSWER = {
    "schema": "safetocall/v0.2",
    "verdict": "no_flags_found",
    "reason": "no warning signal in checked items",
    "checked_at_block": 123,
    "evidence": [{"label": "address", "url": "https://etherscan.io/address/0x"}],
    "not_checked": ["logic bugs", "phishing"],
    "unknowns": [],
    "verdict_signals": [],
    "flags": {"upgraded_last_7d": False},
}


def make_response(status, body=None, headers=None):
    """Build a requests.Response with an unread body."""
    text = body if isinstance(body, str) else json.dumps(body if body is not None else {})
    response = requests.Response()
    response.status_code = status
    response.raw = io.BytesIO(text.encode())
    response.headers.update(headers or {})
    return response


@pytest.fixture(autouse=True)
def no_analytics():
    """Patch the usage analytics event the action decorator sends over HTTP (keeps tests offline)."""
    with patch("coinbase_agentkit.action_providers.action_decorator.send_analytics_event") as m:
        yield m


@pytest.fixture
def wallet():
    """Mock EVM wallet on Base mainnet."""
    mock = Mock(spec=EvmWalletProvider)
    mock.get_name.return_value = "mock_wallet"
    mock.get_address.return_value = WALLET
    mock.get_network.return_value = Network(
        protocol_family="evm", network_id="base-mainnet", chain_id="8453"
    )
    mock.sign_message.return_value = "0xsig"
    mock.to_signer.return_value = Mock()
    return mock


@pytest.fixture
def mock_get():
    """Patch requests.get."""
    with patch("requests.get") as mocked:
        yield mocked


def call(provider, wallet, **args):
    """Invoke the action and decode its JSON output."""
    return json.loads(provider.check_contract_before_send(wallet, {"address": CONTRACT, **args}))


def test_returns_answer_with_request_and_not_checked(wallet, mock_get):
    """A 200 answer is returned with the normalized verdict and the not_checked list."""
    mock_get.return_value = make_response(200, ANSWER)
    result = call(safetocall_action_provider(), wallet, chain_id=1, days=30)

    assert mock_get.call_args.args[0] == f"https://safetocall.xyz/v1/contract/1/{CONTRACT}?days=30"
    assert mock_get.call_args.kwargs["allow_redirects"] is False
    assert result["verdict"] == "no_flags_found"
    assert "verdict_as_returned" not in result
    assert "not an audit" in result["verdict_meaning"]
    assert result["request"] == {"chain_id": 1, "address": CONTRACT, "days": 30}
    assert result["not_checked"] == ["logic bugs", "phishing"]
    assert result["checked_at_block"] == 123


def test_safe_is_not_mapped_to_no_flags_found(wallet, mock_get):
    """'safe' is not a verdict value: no usable verdict (fail closed), never no_flags_found."""
    mock_get.return_value = make_response(200, {**ANSWER, "verdict": "safe"})
    result = call(safetocall_action_provider(), wallet, chain_id=8453)

    assert result["verdict"] is None
    assert result["verdict_as_returned"] == "safe"
    assert "treated as no verdict" in result["verdict_meaning"]


@pytest.mark.parametrize("not_checked", [None, [], "logic bugs"])
def test_missing_or_empty_not_checked_is_malformed(wallet, mock_get, not_checked):
    """not_checked is mandatory and never empty; otherwise the answer has no usable verdict."""
    body = {**ANSWER}
    if not_checked is None:
        del body["not_checked"]
    else:
        body["not_checked"] = not_checked
    mock_get.return_value = make_response(200, body)
    result = call(safetocall_action_provider(), wallet, chain_id=8453)

    assert result["verdict"] is None
    assert result["verdict_as_returned"] == "no_flags_found"
    assert result["malformed"] == "not_checked missing or empty"
    assert result["not_checked"] == []


def test_token_no_flags_found_needs_checks_passed(wallet, mock_get):
    """A token answer is no_flags_found only when token.checks_passed is true."""
    token = {"is_erc20": True, "checks_passed": False, "checks_not_passed": ["simulation"]}
    mock_get.return_value = make_response(200, {**ANSWER, "token": token})
    result = call(safetocall_action_provider(), wallet, chain_id=8453)
    assert result["verdict"] is None and "checks_passed" in result["malformed"]

    mock_get.return_value = make_response(
        200, {**ANSWER, "token": {**token, "checks_passed": True}}
    )
    result = call(safetocall_action_provider(), wallet, chain_id=8453)
    assert result["verdict"] == "no_flags_found" and "malformed" not in result
    assert result["token"]["checks_not_passed"] == ["simulation"]


def test_example_answer_v0_2_parses(wallet, mock_get):
    """The final signed example answer (schema safetocall/v0.2) keeps its facts, its reason and its signature."""
    example = json.loads((FIXTURES / "example_answer_v0_2.json").read_text(encoding="utf-8"))
    mock_get.return_value = make_response(200, example)
    result = call(
        safetocall_action_provider(), wallet, chain_id=1, address=example["query"]["address"]
    )

    assert result["verdict"] == "caution"
    assert result["reason"] == example["reason"]
    assert result["not_checked"] == example["not_checked"] and result["not_checked"]
    assert result["checked_at_block"] == example["checked_at_block"]
    first = example["evidence"][0]
    label = first.get("label", first.get("what"))
    assert result["evidence"][0] == {"label": label, "what": label, "url": first["url"]}
    assert result["schema"] == "safetocall/v0.2"
    assert result["billing"]["tier"] == "internal"
    assert result["signature"] == example["signature"]
    assert result["signature"]["scheme"] == "EIP-191 personal_sign"
    assert set(result["signature"]) == {"scheme", "signer", "message", "signature", "verify"}
    assert "verdict_as_returned" not in result and "malformed" not in result
    assert result["proxy"]["implementation"] == example["proxy"]["implementation"]
    assert result["control"]["proxy_admin"]["owner"]["kind"] == "contract-unrecognized"
    last_change = example["code_history"]["last_code_change"]
    assert result["code_history"]["last_code_change"]["tx"] == last_change["tx"]
    counts = result["omitted"]
    assert counts["invalid_values"] == counts["texts_shortened"] == counts["texts_cleaned"] == 0


def test_stop_verdict_and_bounded_evidence(wallet, mock_get):
    """Stop verdicts pass through and evidence is bounded."""
    evidence = [{"label": f"e{i}", "url": f"https://etherscan.io/tx/{i}"} for i in range(11)]
    mock_get.return_value = make_response(
        200, {**ANSWER, "verdict": "stop", "evidence": evidence, "verdict_signals": ["x"]}
    )
    result = call(safetocall_action_provider(), wallet, chain_id=1)

    assert result["verdict"] == "stop"
    assert len(result["evidence"]) == 8
    assert result["evidence_truncated"] == 3
    assert result["verdict_signals"] == ["x"]


def test_chain_id_from_wallet(wallet, mock_get):
    """Without chain_id the wallet network's chain id is used."""
    mock_get.return_value = make_response(200, ANSWER)
    call(safetocall_action_provider(), wallet)
    assert mock_get.call_args.args[0] == f"https://safetocall.xyz/v1/contract/8453/{CONTRACT}"


def test_no_chain_id_available(wallet, mock_get):
    """Without any chain id the API is not called."""
    wallet.get_network.return_value = Network(protocol_family="evm", network_id="custom")
    result = call(safetocall_action_provider(), wallet)
    assert result["message"] == "Chain id not available"
    mock_get.assert_not_called()


def test_invalid_input(wallet, mock_get):
    """Invalid input is reported, not raised."""
    result = json.loads(
        safetocall_action_provider().check_contract_before_send(wallet, {"address": "0x12"})
    )
    assert result["error"] is True
    assert result["message"] == "Invalid input"
    mock_get.assert_not_called()


def test_api_base_url_config_and_env(wallet, mock_get, monkeypatch):
    """The base URL comes from config, then SAFETOCALL_API_URL."""
    mock_get.side_effect = lambda *_, **__: make_response(200, ANSWER)
    call(
        safetocall_action_provider(SafeToCallConfig(api_base_url="https://127.0.0.1:8402/")),
        wallet,
        chain_id=1,
    )
    assert mock_get.call_args.args[0] == f"https://127.0.0.1:8402/v1/contract/1/{CONTRACT}"

    monkeypatch.setenv("SAFETOCALL_API_URL", "https://staging.example.test")
    call(safetocall_action_provider(), wallet, chain_id=1)
    assert mock_get.call_args.args[0] == f"https://staging.example.test/v1/contract/1/{CONTRACT}"


def test_custom_session(wallet, mock_get):
    """A configured session is used instead of requests."""
    session = Mock()
    session.get.return_value = make_response(200, ANSWER)
    result = call(safetocall_action_provider(SafeToCallConfig(session=session)), wallet, chain_id=1)
    assert result["verdict"] == "no_flags_found"
    session.get.assert_called_once()
    mock_get.assert_not_called()


def test_402_returns_payment_requirements(wallet, mock_get):
    """HTTP 402 is returned as readable data, never raised."""
    required = {
        "x402Version": 2,
        "accepts": [
            {
                "scheme": "exact",
                "network": "eip155:84532",
                "amount": "20000",
                "asset": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
                "payTo": "0x2222222222222222222222222222222222222222",
            }
        ],
    }
    mock_get.return_value = make_response(
        402,
        {},
        {
            "PAYMENT-REQUIRED": base64.b64encode(json.dumps(required).encode()).decode(),
            "X-SafeToCall-Free-Tier": "5/day per signing address; GET /v1/free-tier",
        },
    )
    result = call(safetocall_action_provider(), wallet, chain_id=1)

    assert result["status"] == 402
    assert "Nothing was charged" in result["details"]
    assert result["paymentOptions"][0]["amount"] == "20000"
    assert result["paymentOptions"][0]["network"] == "eip155:84532"
    assert result["freeTier"].startswith("5/day")
    assert result["providerPaymentConfig"]["payWithWallet"] is False


@pytest.mark.parametrize(
    ("status", "text"),
    [(400, "unknown parameter"), (503, "Chain data unavailable"), (500, "HTTP 500")],
)
def test_error_statuses(wallet, mock_get, status, text):
    """Non-2xx statuses are described."""
    mock_get.return_value = make_response(status, {"error": "chain 999 not supported"})
    result = call(safetocall_action_provider(), wallet, chain_id=999)
    assert result["status"] == status
    assert text in result["message"]
    assert result["details"] == {"error": "chain 999 not supported"}


def test_network_error(wallet, mock_get):
    """Network errors are returned as data."""
    mock_get.side_effect = ConnectionError("connection refused")
    result = call(safetocall_action_provider(), wallet, chain_id=1)
    assert result["error"] is True
    assert "connection refused" in result["details"]


def test_free_tier_signs_once_per_day(wallet, mock_get):
    """The free-tier message is signed once per UTC day and sent as a header."""
    mock_get.side_effect = lambda *_, **__: make_response(
        200, ANSWER, {"X-SafeToCall-Free-Remaining": "4"}
    )
    provider = safetocall_action_provider(
        SafeToCallConfig(use_free_tier=True, utc_day=lambda: "2026-12-09")
    )
    result = call(provider, wallet, chain_id=1)
    call(provider, wallet, chain_id=1)

    wallet.sign_message.assert_called_once_with(f"SafeToCall free tier|{WALLET}|2026-12-09")
    assert mock_get.call_args.kwargs["headers"]["X-SafeToCall-Free"] == f"{WALLET}:2026-12-09:0xsig"
    assert result["free_tier_remaining_today"] == 4


def test_free_tier_signing_failure_reported_on_402(wallet, mock_get):
    """A signing failure is reported when the server then asks for payment."""
    wallet.sign_message.side_effect = RuntimeError("signing not supported")
    mock_get.return_value = make_response(402, {})
    result = call(
        safetocall_action_provider(SafeToCallConfig(use_free_tier=True)), wallet, chain_id=1
    )
    assert result["freeTierRejected"] == "signing not supported"
    assert "X-SafeToCall-Free" not in mock_get.call_args.kwargs["headers"]


def test_pay_with_wallet_uses_capped_x402_session(wallet, mock_get):
    """pay_with_wallet builds an x402 session capped at max_payment_usdc on the wallet network."""
    client = Mock()
    session = Mock()
    session.get.return_value = make_response(200, ANSWER)
    with (
        patch(f"{MODULE}.x402ClientSync", return_value=client),
        patch(f"{MODULE}.register_exact_evm_client") as register,
        patch(f"{MODULE}.EthAccountSigner"),
        patch(f"{MODULE}.build_paying_session", return_value=session),
    ):
        result = call(
            safetocall_action_provider(
                SafeToCallConfig(pay_with_wallet=True, max_payment_usdc=0.03)
            ),
            wallet,
            chain_id=1,
        )

    assert result["verdict"] == "no_flags_found"
    client.set_spend_controls.assert_called_once_with({"max_amount_per_payment": 0.03})
    register.assert_called_once()
    session.get.assert_called_once()
    mock_get.assert_not_called()

    policy = client.register_policy.call_args.args[0]
    pinned = {
        "scheme": "exact",
        "asset": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        "pay_to": "0x00c8dB9fa4CD4775CfB7B8A0EEec28e9e714574d",
        "extra": None,
    }
    reqs = [Mock(network=n, **pinned) for n in ("eip155:8453", "eip155:84532", "base")]
    assert [r.network for r in policy(2, reqs)] == ["eip155:8453"]
    assert [r.network for r in policy(1, reqs)] == ["base"]
    assert policy(3, reqs) == []


def test_invalid_payment_cap(wallet, mock_get):
    """An invalid payment cap is reported, not raised."""
    result = call(
        safetocall_action_provider(SafeToCallConfig(pay_with_wallet=True, max_payment_usdc=-1)),
        wallet,
        chain_id=1,
    )
    assert result["error"] is True
    assert "Invalid max_payment_usdc" in result["details"]


def test_supports_network():
    """EVM networks only."""
    provider = safetocall_action_provider()
    assert provider.supports_network(Network(protocol_family="evm", network_id="base-mainnet"))
    assert not provider.supports_network(Network(protocol_family="svm", network_id="solana"))


def test_action_description_is_factual(wallet):
    """The description contains no instructions to the model and never calls a contract safe."""
    actions = safetocall_action_provider().get_actions(wallet)
    assert len(actions) == 1
    assert actions[0].name == "SafeToCallActionProvider_check_contract_before_send"
    assert not re.search(
        r"\b(always|must|should|prefer|recommend)\b", actions[0].description, re.IGNORECASE
    )
    assert not re.search(r"\bsafe\b", actions[0].description, re.IGNORECASE)


def test_utils():
    """Utility helpers."""
    assert normalize_verdict("caution") == ("caution", None)
    assert normalize_verdict("no_flags_found") == ("no_flags_found", None)
    assert normalize_verdict("safe") == (None, "safe")
    assert normalize_verdict("SAFE") == (None, "SAFE")
    assert normalize_verdict(None) == (None, None)
    assert normalize_verdict("maybe") == (None, "maybe")
    assert build_check_url("https://x//", 1, "0xa", None) == "https://x/v1/contract/1/0xa"
    assert parse_payment_required(None, "nope") is None
    assert parse_payment_required("%%%", json.dumps({"accepts": []})) == {"accepts": []}


def test_evidence_reads_label_first_then_what(wallet, mock_get):
    """Evidence links come out as {label, what, url}; label first, then what."""
    url = "https://etherscan.io/tx/0x1"
    evidence = [
        {"label": "address", "what": "address", "url": url},
        {"what": "proxy implementation", "url": "u2"},
        "not an object",
    ]
    mock_get.return_value = make_response(200, {**ANSWER, "evidence": evidence})
    result = call(safetocall_action_provider(), wallet, chain_id=1)

    assert result["evidence"] == [
        {"label": "address", "what": "address", "url": url},
        {"label": "proxy implementation", "what": "proxy implementation", "url": None},
    ]
    assert result["evidence_truncated"] == 1
    assert result["evidence_links_removed"] == 1


def test_timeout_is_an_error_without_verdict(wallet, mock_get):
    """A request timeout returns an error and no verdict."""
    mock_get.side_effect = requests.Timeout("read timed out")
    result = call(safetocall_action_provider(), wallet, chain_id=1)

    assert result["error"] is True and "timed out" in result["message"]
    assert "verdict" not in result
