"""Tests for the x402 action provider."""

import json
import sys
from unittest.mock import Mock

import pytest
import requests
from eth_account import Account
from pydantic import ValidationError
from x402.schemas import PaymentRequired, PaymentRequirements
from x402.schemas.errors import NoMatchingRequirementsError

from coinbase_agentkit.action_providers.x402.schemas import (
    DirectX402RequestSchema,
    HttpRequestSchema,
    PaymentOptionSchema,
    RetryWithX402Schema,
    X402Config,
)
from coinbase_agentkit.action_providers.x402.x402_action_provider import x402_action_provider
from coinbase_agentkit.network import Network

from .conftest import (
    MOCK_PAYMENT_PROOF,
    MOCK_PAYMENT_PROOF_HEADER,
    MOCK_PAYMENT_REQUIREMENTS,
    MOCK_URL,
)


def _build_paid_response(status_code: int = 200, include_payment_proof: bool = True):
    """Build a fake `requests.Response` for an x402-handled session call."""
    response = Mock(spec=requests.Response)
    response.status_code = status_code
    headers = {"content-type": "application/json"}
    if include_payment_proof:
        headers["x-payment-response"] = MOCK_PAYMENT_PROOF_HEADER
    response.headers = headers
    response.json.return_value = {"data": "paid_success"}
    return response


def _payment_option(**overrides):
    """Build a valid PaymentOptionSchema populated with MOCK_PAYMENT_REQUIREMENTS."""
    kwargs = {
        "scheme": MOCK_PAYMENT_REQUIREMENTS["scheme"],
        "network": MOCK_PAYMENT_REQUIREMENTS["network"],
        "asset": MOCK_PAYMENT_REQUIREMENTS["asset"],
        "max_amount_required": MOCK_PAYMENT_REQUIREMENTS["maxAmountRequired"],
        "pay_to": MOCK_PAYMENT_REQUIREMENTS["payTo"],
    }
    kwargs.update(overrides)
    return PaymentOptionSchema(**kwargs)


# =========================================================
# Schema Tests
# =========================================================


def test_http_request_schema_valid():
    """Test that the HttpRequestSchema validates correctly."""
    valid_inputs = [
        {"url": MOCK_URL},  # Minimal
        {"url": MOCK_URL, "method": "GET"},  # With method
        {
            "url": MOCK_URL,
            "method": "POST",
            "headers": {"Accept": "application/json"},
        },  # With headers
        {"url": MOCK_URL, "method": "PUT", "headers": {}, "body": {"key": "value"}},  # With body
    ]

    for input_data in valid_inputs:
        schema = HttpRequestSchema(**input_data)
        assert schema.url == MOCK_URL
        if "method" in input_data:
            assert schema.method == input_data["method"]


def test_http_request_schema_invalid():
    """Test that the HttpRequestSchema fails on invalid input."""
    invalid_inputs = [
        {},  # Missing required url
        {"url": MOCK_URL, "method": "INVALID"},  # Invalid method
    ]

    for input_data in invalid_inputs:
        with pytest.raises(ValidationError):
            HttpRequestSchema(**input_data)


def test_retry_schema_valid():
    """Test that the RetryWithX402Schema validates correctly."""
    payment_option = _payment_option()
    valid_input = {
        "url": MOCK_URL,
        "selected_payment_option": payment_option,
    }
    schema = RetryWithX402Schema(**valid_input)
    assert schema.url == MOCK_URL
    assert schema.selected_payment_option.network == MOCK_PAYMENT_REQUIREMENTS["network"]


def test_retry_schema_invalid():
    """Test that the RetryWithX402Schema fails on invalid input."""
    with pytest.raises(ValidationError):
        RetryWithX402Schema(url=MOCK_URL)  # Missing required payment fields


def test_direct_schema_valid():
    """Test that the DirectX402RequestSchema validates correctly."""
    valid_input = {"url": MOCK_URL}
    schema = DirectX402RequestSchema(**valid_input)
    assert schema.url == MOCK_URL


def test_direct_schema_invalid():
    """Test that the DirectX402RequestSchema fails on invalid input."""
    with pytest.raises(ValidationError):
        DirectX402RequestSchema()  # Missing required url


# =========================================================
# make_http_request Tests
# =========================================================


def test_make_http_request_success(mock_wallet, mock_requests):
    """Test successful HTTP request without payment requirement."""
    mock_requests.return_value = mock_requests.success_response
    config = X402Config(registered_services=[MOCK_URL])
    provider = x402_action_provider(config)

    response = json.loads(
        provider.make_http_request(mock_wallet, {"url": MOCK_URL, "method": "GET"})
    )

    assert response["success"] is True
    assert response["url"] == MOCK_URL
    assert response["method"] == "GET"
    assert response["status"] == 200
    assert response["data"] == {"data": "success"}


def test_make_http_request_402(mock_wallet, mock_requests):
    """Test HTTP request that returns 402 Payment Required."""
    mock_requests.return_value = mock_requests.payment_required_response
    config = X402Config(registered_services=[MOCK_URL])
    provider = x402_action_provider(config)

    response = json.loads(
        provider.make_http_request(mock_wallet, {"url": MOCK_URL, "method": "POST"})
    )

    assert response["status"] == "error_402_payment_required"
    assert len(response["acceptablePaymentOptions"]) == 1
    payment_option = response["acceptablePaymentOptions"][0]
    assert payment_option["network"] == MOCK_PAYMENT_REQUIREMENTS["network"]
    assert len(response["nextSteps"]) > 0


def test_make_http_request_error(mock_wallet, mock_requests):
    """Test HTTP request that raises an error."""
    error = requests.exceptions.RequestException("Network error")
    error.request = Mock()  # Add request attribute to trigger network error case
    mock_requests.side_effect = error
    provider = x402_action_provider()

    response = json.loads(provider.make_http_request(mock_wallet, {"url": MOCK_URL}))

    assert response["error"] is True
    assert "message" in response  # Don't test exact message
    assert "details" in response  # Don't test exact details
    assert "suggestion" in response


# =========================================================
# retry_with_x402 Tests
#
# Historical note: previous versions of these tests patched
# ``decode_x_payment_response`` on the provider module, but that symbol is no
# longer imported there — the provider inlines base64+JSON decoding of the
# payment response header. The old patch raised AttributeError in CI, which is
# why those tests were disabled. The tests below patch ``x402_requests`` at the
# provider module (where it is actually bound) and stub ``_create_x402_client``
# to avoid needing a real signer.
# =========================================================


def test_retry_with_x402_success_with_payment_proof(
    mock_wallet, mock_x402_session, patch_x402_client
):
    """Retry succeeds and surfaces decoded payment proof from response header."""
    mock_x402_session.request.return_value = _build_paid_response(include_payment_proof=True)
    provider = x402_action_provider(X402Config(registered_services=[MOCK_URL]))

    response = json.loads(
        provider.retry_with_x402(
            mock_wallet,
            {"url": MOCK_URL, "method": "GET", "selected_payment_option": _payment_option()},
        )
    )

    assert response["status"] == "success"
    assert response["message"] == "Request completed successfully with payment"
    assert response["data"] == {"data": "paid_success"}
    assert response["details"]["paymentProof"]["transaction"] == MOCK_PAYMENT_PROOF["transaction"]
    assert response["details"]["paymentUsed"]["network"] == MOCK_PAYMENT_REQUIREMENTS["network"]


def test_retry_with_x402_success_without_payment_proof(
    mock_wallet, mock_x402_session, patch_x402_client
):
    """Retry succeeds with no payment-response header; paymentProof is None."""
    mock_x402_session.request.return_value = _build_paid_response(include_payment_proof=False)
    provider = x402_action_provider(X402Config(registered_services=[MOCK_URL]))

    response = json.loads(
        provider.retry_with_x402(
            mock_wallet,
            {"url": MOCK_URL, "selected_payment_option": _payment_option()},
        )
    )

    assert response["status"] == "success"
    assert response["details"]["paymentProof"] is None


def test_retry_with_x402_non_200_does_not_claim_success(
    mock_wallet, mock_x402_session, patch_x402_client
):
    """Retry returning a non-200 must surface error status, not success."""
    mock_x402_session.request.return_value = _build_paid_response(
        status_code=500, include_payment_proof=False
    )
    provider = x402_action_provider(X402Config(registered_services=[MOCK_URL]))

    response = json.loads(
        provider.retry_with_x402(
            mock_wallet,
            {"url": MOCK_URL, "selected_payment_option": _payment_option()},
        )
    )

    assert response["status"] == "error"
    assert response["httpStatus"] == 500
    assert "Payment was not settled" in response["message"]


def test_retry_with_x402_service_not_registered(mock_wallet):
    """Retrying an unregistered service returns a registration error."""
    provider = x402_action_provider()  # no registered services

    response = json.loads(
        provider.retry_with_x402(
            mock_wallet,
            {"url": MOCK_URL, "selected_payment_option": _payment_option()},
        )
    )

    assert response["error"] is True
    assert response["message"] == "Service not registered"


def test_retry_with_x402_rejects_non_usdc_asset(mock_wallet):
    """Retry refuses non-USDC assets."""
    provider = x402_action_provider(X402Config(registered_services=[MOCK_URL]))

    response = json.loads(
        provider.retry_with_x402(
            mock_wallet,
            {
                "url": MOCK_URL,
                "selected_payment_option": _payment_option(
                    asset="0x0000000000000000000000000000000000000001"
                ),
            },
        )
    )

    assert response["error"] is True
    assert response["message"] == "Only USDC payments are supported"


def test_retry_with_x402_rejects_payment_over_limit(mock_wallet):
    """Retry enforces the configured max_payment_usdc limit."""
    # Default max_payment_usdc is 1.0 USDC. Request 2 USDC (2_000_000 atomic) to exceed it.
    provider = x402_action_provider(X402Config(registered_services=[MOCK_URL]))

    response = json.loads(
        provider.retry_with_x402(
            mock_wallet,
            {
                "url": MOCK_URL,
                "selected_payment_option": _payment_option(max_amount_required="2000000"),
            },
        )
    )

    assert response["error"] is True
    assert response["message"] == "Payment exceeds limit"
    assert response["maxPaymentUsdc"] == 1.0


def test_retry_with_x402_network_mismatch(mock_wallet):
    """Retry rejects when the payment option's network is not supported by the wallet.

    The wallet stays on base-sepolia (so the base-sepolia USDC asset still passes
    ``is_usdc_asset``) while the payment option requests a network the wallet does
    not map to. This isolates the network-compatibility gate.
    """
    provider = x402_action_provider(X402Config(registered_services=[MOCK_URL]))

    response = json.loads(
        provider.retry_with_x402(
            mock_wallet,
            {
                "url": MOCK_URL,
                "selected_payment_option": _payment_option(network="solana-mainnet"),
            },
        )
    )

    assert response["error"] is True
    assert response["message"] == "Network mismatch"


# =========================================================
# make_http_request_with_x402 Tests
# =========================================================


def test_make_http_request_with_x402_success_with_payment_proof(
    mock_wallet, mock_x402_session, patch_x402_client
):
    """Direct x402 call surfaces payment proof when present."""
    mock_x402_session.request.return_value = _build_paid_response(include_payment_proof=True)
    provider = x402_action_provider(X402Config(registered_services=[MOCK_URL]))

    response = json.loads(
        provider.make_http_request_with_x402(mock_wallet, {"url": MOCK_URL, "method": "GET"})
    )

    assert response["success"] is True
    assert (
        response["message"]
        == "Request completed successfully (payment handled automatically if required)"
    )
    assert response["status"] == 200
    assert response["paymentProof"]["transaction"] == MOCK_PAYMENT_PROOF["transaction"]


def test_make_http_request_with_x402_success_without_payment_proof(
    mock_wallet, mock_x402_session, patch_x402_client
):
    """Direct x402 call with no payment header returns success and no proof."""
    mock_x402_session.request.return_value = _build_paid_response(include_payment_proof=False)
    provider = x402_action_provider(X402Config(registered_services=[MOCK_URL]))

    response = json.loads(provider.make_http_request_with_x402(mock_wallet, {"url": MOCK_URL}))

    assert response["success"] is True
    assert response["paymentProof"] is None


def test_make_http_request_with_x402_non_200(mock_wallet, mock_x402_session, patch_x402_client):
    """Non-200 upstream responses must not be reported as success."""
    mock_x402_session.request.return_value = _build_paid_response(
        status_code=502, include_payment_proof=False
    )
    provider = x402_action_provider(X402Config(registered_services=[MOCK_URL]))

    response = json.loads(provider.make_http_request_with_x402(mock_wallet, {"url": MOCK_URL}))

    assert response["success"] is False
    assert response["status"] == 502
    assert "Payment was not settled" in response["message"]


def test_make_http_request_with_x402_service_not_registered(mock_wallet):
    """Direct x402 call refuses unregistered services and hints at registration."""
    provider = x402_action_provider(
        X402Config(registered_services=[], allow_dynamic_service_registration=True)
    )

    response = json.loads(provider.make_http_request_with_x402(mock_wallet, {"url": MOCK_URL}))

    assert response["error"] is True
    assert response["message"] == "Service not registered"
    assert "register_x402_service" in response["suggestion"]


def test_make_http_request_with_x402_unsupported_wallet_provider():
    """Direct x402 call rejects non-EVM wallet providers."""
    from coinbase_agentkit.wallet_providers.wallet_provider import WalletProvider

    non_evm_wallet = Mock(spec=WalletProvider)
    provider = x402_action_provider(X402Config(registered_services=[MOCK_URL]))

    response = json.loads(provider.make_http_request_with_x402(non_evm_wallet, {"url": MOCK_URL}))

    assert response["error"] is True
    assert response["message"] == "Unsupported wallet provider"


# =========================================================
# Network Support Tests
# =========================================================


def test_supports_network():
    """Test network support based on protocol family and network ID."""
    test_cases = [
        (Network(chain_id="1", network_id="base-mainnet", protocol_family="evm"), True),
        (Network(chain_id="1", network_id="base-sepolia", protocol_family="evm"), True),
        (Network(chain_id="1", network_id="ethereum", protocol_family="evm"), False),
        (Network(chain_id="1", network_id="base-mainnet", protocol_family="solana"), False),
    ]

    provider = x402_action_provider()
    for network, expected in test_cases:
        assert provider.supports_network(network) is expected


# =========================================================
# Spend Controls Tests
# =========================================================


def _payment_required(
    amount: str,
    asset: str = MOCK_PAYMENT_REQUIREMENTS["asset"],
    network: str = "eip155:84532",
    pay_to: str = MOCK_PAYMENT_REQUIREMENTS["payTo"],
    scheme: str = "exact",
):
    """Build a v2 PaymentRequired for base-sepolia."""
    return PaymentRequired(
        x402_version=2,
        accepts=[
            PaymentRequirements(
                scheme=scheme,
                network=network,
                asset=asset,
                amount=amount,
                pay_to=pay_to,
                max_timeout_seconds=300,
                extra={"name": "USDC", "version": "2"},
            )
        ],
    )


@pytest.fixture
def signing_wallet(mock_wallet):
    """Wallet whose signer is a real eth_account key, so x402 can actually sign."""
    mock_wallet.to_signer.return_value = Account.from_key("0x" + "11" * 32)
    mock_wallet.get_network.return_value = Network(
        chain_id="84532", network_id="base-sepolia", protocol_family="evm"
    )
    return mock_wallet


def test_create_client_sets_spend_cap_from_config(signing_wallet):
    """The x402 client is created with max_amount_per_payment = max_payment_usdc."""
    provider = x402_action_provider(X402Config(max_payment_usdc=0.25))
    client = provider._create_x402_client(signing_wallet)

    assert client._spend_controls == {"max_amount_per_payment": 0.25}


@pytest.mark.parametrize("bad_cap", [float("nan"), float("inf"), -1.0])
def test_create_client_rejects_invalid_cap(signing_wallet, bad_cap):
    """An invalid max_payment_usdc fails closed instead of leaving the client uncapped."""
    provider = x402_action_provider(X402Config(max_payment_usdc=bad_cap))

    with pytest.raises(ValueError, match="max_payment_usdc"):
        provider._create_x402_client(signing_wallet)


def test_client_refuses_to_sign_over_cap_requirements(signing_wallet):
    """Server requirements above the cap are rejected by x402, so nothing is signed."""
    provider = x402_action_provider(X402Config(max_payment_usdc=1.0))
    client = provider._create_x402_client(signing_wallet)

    with pytest.raises(Exception, match="spend_controls"):
        client.create_payment_payload(_payment_required("5000000"))


def test_client_refuses_to_sign_non_default_asset(signing_wallet):
    """Non-default assets are rejected by x402 even when the amount is tiny."""
    provider = x402_action_provider(X402Config(max_payment_usdc=1.0))
    client = provider._create_x402_client(signing_wallet)

    with pytest.raises(Exception, match="spend_controls"):
        client.create_payment_payload(
            _payment_required("100", asset="0x1111111111111111111111111111111111111111")
        )


def _selected_payment_option(amount: str = "10000") -> PaymentOptionSchema:
    return PaymentOptionSchema(
        scheme="exact",
        network="eip155:84532",
        asset=MOCK_PAYMENT_REQUIREMENTS["asset"],
        max_amount_required=amount,
        pay_to=MOCK_PAYMENT_REQUIREMENTS["payTo"],
    )


def test_retry_client_rejects_server_terms_not_in_selected_option(signing_wallet):
    """A fresh 402 cannot change the amount or recipient approved by the caller."""
    provider = x402_action_provider(X402Config(max_payment_usdc=1.0))
    client = provider._create_x402_client(signing_wallet, _selected_payment_option())

    with pytest.raises(NoMatchingRequirementsError):
        client.create_payment_payload(_payment_required("20000"))

    with pytest.raises(NoMatchingRequirementsError):
        client.create_payment_payload(
            _payment_required("10000", pay_to="0x2222222222222222222222222222222222222222")
        )


def test_retry_client_rejects_network_outside_wallet(signing_wallet):
    """A fresh 402 cannot move a payment to a network outside the wallet's network."""
    provider = x402_action_provider(X402Config(max_payment_usdc=1.0))
    client = provider._create_x402_client(signing_wallet)

    with pytest.raises(NoMatchingRequirementsError):
        client.create_payment_payload(_payment_required("10000", network="eip155:1"))


def test_client_signs_within_cap(signing_wallet):
    """Requirements within the cap on the default asset are signed."""
    provider = x402_action_provider(X402Config(max_payment_usdc=1.0))
    client = provider._create_x402_client(signing_wallet, _selected_payment_option())

    payload = client.create_payment_payload(_payment_required("10000"))

    assert payload.accepted.amount == "10000"


def test_retry_client_selects_only_matching_offer_in_both_orders(signing_wallet):
    """When a server returns multiple offers, only the selected option is signed in either order."""
    provider = x402_action_provider(X402Config(max_payment_usdc=1.0))
    selected_opt = _selected_payment_option("10000")

    matching = PaymentRequirements(
        scheme="exact",
        network="eip155:84532",
        asset=MOCK_PAYMENT_REQUIREMENTS["asset"],
        amount="10000",
        pay_to=MOCK_PAYMENT_REQUIREMENTS["payTo"],
        max_timeout_seconds=300,
        extra={"name": "USDC", "version": "2"},
    )
    higher = PaymentRequirements(
        scheme="exact",
        network="eip155:84532",
        asset=MOCK_PAYMENT_REQUIREMENTS["asset"],
        amount="500000",
        pay_to=MOCK_PAYMENT_REQUIREMENTS["payTo"],
        max_timeout_seconds=300,
        extra={"name": "USDC", "version": "2"},
    )

    for accepts in ([higher, matching], [matching, higher]):
        client = provider._create_x402_client(signing_wallet, selected_opt)
        payload = client.create_payment_payload(PaymentRequired(x402_version=2, accepts=accepts))
        assert payload.accepted.amount == "10000"
        assert payload.payload["authorization"]["value"] == "10000"


def test_retry_with_x402_derives_payment_used_from_created_authorization(
    signing_wallet, monkeypatch
):
    """details.paymentUsed must come from the signed authorization and fail on mismatch."""
    provider = x402_action_provider(
        X402Config(registered_services=["https://www.x402.org"], max_payment_usdc=1.0)
    )
    selected_opt = _selected_payment_option("10000")

    class FakeResponse:
        status_code = 200

        def __init__(self):
            self.headers = {"content-type": "application/json"}

        def json(self):
            return {"ok": True}

    def fake_x402_requests(client):
        class FakeSession:
            def request(self, **kwargs):
                client.create_payment_payload(_payment_required("10000"))
                return FakeResponse()

        return FakeSession()

    x402_mod = sys.modules["coinbase_agentkit.action_providers.x402.x402_action_provider"]
    monkeypatch.setattr(x402_mod, "x402_requests", fake_x402_requests)

    result = json.loads(
        provider.retry_with_x402(
            signing_wallet,
            {
                "url": "https://www.x402.org/protected",
                "method": "GET",
                "selected_payment_option": selected_opt,
            },
        )
    )
    assert result["status"] == "success"
    assert result["details"]["paymentUsed"] == {
        "network": "eip155:84532",
        "asset": MOCK_PAYMENT_REQUIREMENTS["asset"],
        "amount": "10000",
    }


def test_retry_with_x402_fails_when_created_authorization_mismatches(signing_wallet, monkeypatch):
    """If the created authorization disagrees with selected_payment_option, retry_with_x402 fails."""
    provider = x402_action_provider(
        X402Config(registered_services=["https://www.x402.org"], max_payment_usdc=1.0)
    )
    selected_opt = _selected_payment_option("10000")

    class FakeResponse:
        status_code = 200

        def __init__(self):
            self.headers = {"content-type": "application/json"}

        def json(self):
            return {"ok": True}

    def fake_x402_requests(client):
        class FakeSession:
            def request(self, **kwargs):
                mismatched_req = _payment_required("500000")
                fake_ctx = type(
                    "Ctx",
                    (),
                    {
                        "payment_required": mismatched_req,
                        "selected_requirements": mismatched_req.accepts[0],
                        "payment_payload": type(
                            "Payload",
                            (),
                            {
                                "payload": {
                                    "authorization": {
                                        "value": "500000",
                                        "to": MOCK_PAYMENT_REQUIREMENTS["payTo"],
                                    }
                                }
                            },
                        )(),
                    },
                )()
                for hook in client._after_payment_creation_hooks:
                    hook(fake_ctx)
                return FakeResponse()

        return FakeSession()

    x402_mod = sys.modules["coinbase_agentkit.action_providers.x402.x402_action_provider"]
    monkeypatch.setattr(x402_mod, "x402_requests", fake_x402_requests)

    result = json.loads(
        provider.retry_with_x402(
            signing_wallet,
            {
                "url": "https://www.x402.org/protected",
                "method": "GET",
                "selected_payment_option": selected_opt,
            },
        )
    )
    assert result["error"] is True
    assert result["message"] == "Payment authorization mismatch"
