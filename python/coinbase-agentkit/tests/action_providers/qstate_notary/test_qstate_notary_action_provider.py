"""Tests for the qstate notary action provider.

HTTP is faked at the requests adapter, so the real x402 client signs real payment payloads
with a throwaway key; nothing touches the network.
"""

import base64
import hashlib
import io
import json
from unittest.mock import Mock, patch

import pytest
import requests
from eth_account import Account
from requests.structures import CaseInsensitiveDict

from coinbase_agentkit.action_providers.qstate_notary.qstate_notary_action_provider import (
    BASE_USDC,
    QstateNotaryActionProvider,
    qstate_notary_action_provider,
)
from coinbase_agentkit.action_providers.qstate_notary.schemas import QstateNotaryConfig
from coinbase_agentkit.network import Network
from coinbase_agentkit.wallet_providers.evm_wallet_provider import EvmWalletProvider

# Throwaway key; it holds nothing on any chain.
ACCOUNT = Account.from_key("0x" + "11" * 32)
PAY_TO = "0x5f2dAbA9EA8B95d86195412A24F3Ab0168791696"
RECEIPT = {"receipt_format": "qstate-notary/v1", "type": "single", "hash": "ab" * 32}
SETTLEMENT = {"success": True, "transaction": "0x" + "cd" * 32, "network": "eip155:8453"}


def terms(url: str, amount: str = "10000", network: str = "eip155:8453") -> dict:
    """x402 v2 terms as the notary sends them in a 402."""
    return {
        "x402Version": 2,
        "error": "Payment required",
        "resource": {"url": url, "description": "qstate notary", "mimeType": "application/json"},
        "accepts": [
            {
                "scheme": "exact",
                "network": network,
                "amount": amount,
                "asset": BASE_USDC,
                "payTo": PAY_TO,
                "maxTimeoutSeconds": 120,
                "extra": {"name": "USD Coin", "version": "2"},
            }
        ],
    }


def make_response(request, status: int, body: dict, headers: dict | None = None):
    """Build a requests.Response for the fake notary."""
    response = requests.Response()
    response.status_code = status
    response._content = json.dumps(body).encode()
    response.raw = io.BytesIO(response._content)
    response.headers = CaseInsensitiveDict({"content-type": "application/json", **(headers or {})})
    response.url = request.url
    response.request = request
    return response


class FakeNotary:
    """Answers 402 until a request carries a payment signature, then 200."""

    def __init__(self, amount: str = "10000", network: str = "eip155:8453", reply: dict = RECEIPT):
        self.amount = amount
        self.network = network
        self.reply = reply
        self.requests = []

    def send(self, adapter, request, **kwargs):
        """Answer one request like the notary does."""
        self.requests.append(request)
        offer = terms(request.url, self.amount, self.network)
        if "PAYMENT-SIGNATURE" not in request.headers:
            header = base64.b64encode(json.dumps(offer).encode()).decode()
            return make_response(request, 402, offer, {"PAYMENT-REQUIRED": header})
        proof = base64.b64encode(json.dumps(SETTLEMENT).encode()).decode()
        return make_response(request, 200, self.reply, {"PAYMENT-RESPONSE": proof})

    def body(self, i: int) -> dict:
        """Return the JSON body of the i-th request."""
        return json.loads(self.requests[i].body)

    def payment(self, i: int) -> dict:
        """Decode the x402 payment payload of the i-th request."""
        return json.loads(base64.b64decode(self.requests[i].headers["PAYMENT-SIGNATURE"]))


@pytest.fixture(autouse=True)
def no_analytics():
    """Keep AgentKit analytics events off the network."""
    with patch("coinbase_agentkit.action_providers.action_decorator.send_analytics_event"):
        yield


@pytest.fixture
def wallet():
    """EVM wallet provider whose signer is the throwaway key."""
    mock = Mock(spec=EvmWalletProvider)
    mock.get_address.return_value = ACCOUNT.address
    mock.to_signer.return_value = ACCOUNT
    return mock


@pytest.fixture
def notary():
    """Fake notary behind every requests adapter."""
    fake = FakeNotary()

    def send(adapter, request, **kwargs):
        return fake.send(adapter, request, **kwargs)

    with patch("requests.adapters.HTTPAdapter.send", send):
        yield fake


def test_notarize_hash_hashes_text_locally_and_pays_on_base(wallet, notary):
    """Test notarize hash hashes text locally and pays on base."""
    provider = qstate_notary_action_provider()
    result = json.loads(
        provider.notarize_hash(wallet, {"text": "contract v3", "context": "contract-118.pdf"})
    )

    assert result["success"] is True
    assert result["data"] == RECEIPT
    assert result["paymentProof"] == SETTLEMENT
    assert notary.requests[0].url == "https://qstate.tensorust.com/api/notarize"
    assert notary.body(1) == {
        "hash": hashlib.sha256(b"contract v3").hexdigest(),
        "hash_alg": "sha256",
        "context": "contract-118.pdf",
    }
    paid = notary.payment(1)
    assert paid["accepted"]["network"] == "eip155:8453"
    assert paid["accepted"]["asset"] == BASE_USDC
    authorization = paid["payload"]["authorization"]
    assert authorization["from"].lower() == ACCOUNT.address.lower()
    assert authorization["to"].lower() == PAY_TO.lower()
    assert authorization["value"] == "10000"


def test_notarize_batch_sends_normalized_digests(wallet, notary):
    """Test notarize batch sends normalized digests."""
    notary.amount = "100000"
    notary.reply = {"receipt": RECEIPT, "items": [{"index": 0}, {"index": 1}]}
    provider = qstate_notary_action_provider()
    result = json.loads(
        provider.notarize_batch(
            wallet, {"hashes": ["AB" * 32, "0x" + "cd" * 32], "context": "run-7"}
        )
    )

    assert result["success"] is True
    assert notary.requests[0].url == "https://qstate.tensorust.com/api/notarize/batch"
    assert notary.body(1) == {
        "hashes": ["ab" * 32, "cd" * 32],
        "hash_alg": "sha256",
        "context": "run-7",
    }
    assert notary.payment(1)["payload"]["authorization"]["value"] == "100000"


def test_price_above_the_cap_is_not_paid(wallet, notary):
    """Test price above the cap is not paid."""
    notary.amount = "250000"
    provider = qstate_notary_action_provider(QstateNotaryConfig(max_payment_usdc=0.1))
    result = json.loads(provider.notarize_hash(wallet, {"hash": "ab" * 32}))

    assert result["success"] is False
    assert all("PAYMENT-SIGNATURE" not in r.headers for r in notary.requests)


def test_terms_on_another_network_are_not_paid(wallet, notary):
    """Test terms on another network are not paid."""
    notary.network = "eip155:1"
    result = json.loads(qstate_notary_action_provider().notarize_hash(wallet, {"hash": "ab" * 32}))

    assert result["success"] is False
    assert all("PAYMENT-SIGNATURE" not in r.headers for r in notary.requests)


@pytest.mark.parametrize(
    "args",
    [
        {},
        {"hash": "ab" * 32, "text": "both"},
        {"hash": "abc"},
        {"hash": "zz" * 32},
        {"hash": "ab" * 32, "hash_alg": "sha512"},
        {"text": "a", "hash_alg": "blake3"},
        {"hash": "ab" * 32, "context": "two\nlines"},
    ],
)
def test_bad_notarize_input_is_rejected_before_any_request(wallet, notary, args):
    """Test bad notarize input is rejected before any request."""
    result = json.loads(qstate_notary_action_provider().notarize_hash(wallet, args))

    assert result["success"] is False
    assert notary.requests == []


def test_batch_limits(wallet, notary):
    """Test batch limits."""
    provider = qstate_notary_action_provider()
    too_many = json.loads(provider.notarize_batch(wallet, {"hashes": ["ab" * 32] * 1001}))
    empty = json.loads(provider.notarize_batch(wallet, {"hashes": []}))

    assert too_many["success"] is False
    assert empty["success"] is False
    assert notary.requests == []


def test_verify_receipt_is_free():
    """Test verify receipt is free."""
    response = Mock(status_code=200)
    response.json.return_value = {"valid": True}
    item = {"hash": "ab" * 32, "index": 0, "audit_path": []}
    with patch("requests.post", return_value=response) as post:
        result = json.loads(
            qstate_notary_action_provider().verify_receipt({"receipt": RECEIPT, "item": item})
        )

    assert result == {"success": True, "status": 200, "data": {"valid": True}}
    post.assert_called_once()
    assert post.call_args.args[0] == "https://qstate.tensorust.com/api/verify"
    assert post.call_args.kwargs["json"] == {"receipt": RECEIPT, "item": item}
    assert post.call_args.kwargs["allow_redirects"] is False


def test_an_invalid_receipt_is_reported():
    """Test an invalid receipt is reported."""
    response = Mock(status_code=400)
    response.json.return_value = {"valid": False}
    with patch("requests.post", return_value=response):
        result = json.loads(qstate_notary_action_provider().verify_receipt({"receipt": RECEIPT}))

    assert result["success"] is False
    assert result["data"] == {"valid": False}


def test_supports_base_mainnet_only():
    """Test supports base mainnet only."""
    provider = qstate_notary_action_provider()
    base = Network(protocol_family="evm", network_id="base-mainnet", chain_id="8453")
    sepolia = Network(protocol_family="evm", network_id="base-sepolia", chain_id="84532")

    assert provider.supports_network(base) is True
    assert provider.supports_network(sepolia) is False


def test_config_is_checked():
    """Test config is checked."""
    with pytest.raises(ValueError):
        QstateNotaryActionProvider(QstateNotaryConfig(base_url="http://qstate.tensorust.com"))
    with pytest.raises(ValueError):
        QstateNotaryConfig(max_payment_usdc=-1)
