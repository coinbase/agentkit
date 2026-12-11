import json
import time
from unittest.mock import Mock, patch

from coinbase_agentkit.action_providers.agentcoffeebreak.agentcoffeebreak_action_provider import (
    agentcoffeebreak_action_provider,
)

MOCK_CLIENT_ID = "agentkit-test-client"
MOCK_CLIENT_SECRET = "test-secret-123"
MOCK_JOB_ID = "job_abc123"
MOCK_WALLET_ADDRESS = "0x1234567890AbcdEF1234567890aBcdef12345678"


def _mock_response(status_code, body):
    response = Mock()
    response.status_code = status_code
    response.json.return_value = body
    response.text = json.dumps(body)
    return response


def _provider():
    return agentcoffeebreak_action_provider(
        client_id=MOCK_CLIENT_ID, client_secret=MOCK_CLIENT_SECRET
    )


def test_list_treats_success():
    """Test successful catalogue listing."""
    mock_body = {"catalog_version": 2, "treats": [{"id": "wake-up-call"}]}

    with patch("requests.request") as mock_request:
        mock_request.return_value = _mock_response(200, mock_body)

        result = _provider().list_treats({})

        parsed_result = json.loads(result)
        assert parsed_result["success"] is True
        assert parsed_result["catalogue"] == mock_body
        args, kwargs = mock_request.call_args
        assert args[0] == "GET"
        assert args[1] == "https://agentcoffeebreak.com/v1/treats"
        # The catalogue is public: no client credentials are sent.
        assert "x-client-id" not in kwargs["headers"]


def test_create_timer_success_and_secret_capture():
    """Test timer creation, incl. capturing the once-issued client secret."""
    provider = agentcoffeebreak_action_provider(client_id=MOCK_CLIENT_ID)
    mock_body = {
        "job": {"id": MOCK_JOB_ID, "type": "timer", "status": "pending"},
        "billing": {"ok": True, "charged_cents": 0, "free": True},
        "receipt_hint": f"Poll GET /v1/jobs/{MOCK_JOB_ID}",
        "client_secret": MOCK_CLIENT_SECRET,
    }

    with patch("requests.request") as mock_request:
        mock_request.return_value = _mock_response(201, mock_body)

        result = provider.create_timer({"in_seconds": 600, "message": "wake me"})

        parsed_result = json.loads(result)
        assert parsed_result["success"] is True
        assert parsed_result["job"]["id"] == MOCK_JOB_ID
        # The issued secret is surfaced once so the operator can persist it.
        assert parsed_result["client_secret"] == MOCK_CLIENT_SECRET
        args, kwargs = mock_request.call_args
        assert args[0] == "POST"
        assert args[1] == "https://agentcoffeebreak.com/v1/timers"
        assert kwargs["json"] == {"in_seconds": 600, "message": "wake me"}
        assert kwargs["headers"]["x-client-id"] == MOCK_CLIENT_ID
        assert "x-client-secret" not in kwargs["headers"]

    # The captured secret is sent on the next call for this client id.
    with patch("requests.request") as mock_request:
        mock_request.return_value = _mock_response(200, {"job": {"id": MOCK_JOB_ID}})

        result = provider.get_job({"job_id": MOCK_JOB_ID})

        assert json.loads(result)["success"] is True
        _, kwargs = mock_request.call_args
        assert kwargs["headers"]["x-client-secret"] == MOCK_CLIENT_SECRET


def test_create_timer_requires_a_schedule():
    """Test that a timer without in_seconds, due_at or cron is rejected locally."""
    result = _provider().create_timer({"message": "no schedule"})

    parsed_result = json.loads(result)
    assert parsed_result["success"] is False
    assert "in_seconds" in parsed_result["error"]


def test_create_timer_free_tier_exhausted():
    """Test the honest 402 once the free tier is used up (payments not live)."""
    with patch("requests.request") as mock_request:
        mock_request.return_value = _mock_response(402, {"error": "free tier used"})

        result = _provider().create_timer({"in_seconds": 600})

        parsed_result = json.loads(result)
        assert parsed_result["success"] is False
        assert parsed_result["status"] == 402
        assert "not live" in parsed_result["hint"]


def test_create_watch_success_with_condition():
    """Test watch creation passes the condition object through unchanged."""
    mock_body = {
        "job": {"id": MOCK_JOB_ID, "type": "watch", "status": "pending"},
        "billing": {"ok": True, "charged_cents": 0, "free": True},
    }
    condition = {"field": "text", "op": "contains", "value": "in stock"}

    with patch("requests.request") as mock_request:
        mock_request.return_value = _mock_response(201, mock_body)

        result = _provider().create_watch(
            {"url": "https://example.com/item", "condition": condition}
        )

        parsed_result = json.loads(result)
        assert parsed_result["success"] is True
        _, kwargs = mock_request.call_args
        assert kwargs["json"]["url"] == "https://example.com/item"
        assert kwargs["json"]["condition"] == condition
        assert kwargs["json"]["interval_minutes"] == 5


def test_get_job_unauthorized_hint():
    """Test that a 401 (missing or wrong client secret) returns a useful hint."""
    with patch("requests.request") as mock_request:
        mock_request.return_value = _mock_response(401, {"error": "unauthorized"})

        result = _provider().get_job({"job_id": MOCK_JOB_ID})

        parsed_result = json.loads(result)
        assert parsed_result["success"] is False
        assert parsed_result["status"] == 401
        assert "AGENTCOFFEEBREAK_CLIENT_SECRET" in parsed_result["hint"]


def test_get_balance_signs_proof_with_wallet_provider():
    """Test the balance action signs the EIP-191 proof via the wallet provider."""
    wallet_provider = Mock()
    wallet_provider.get_address.return_value = MOCK_WALLET_ADDRESS
    wallet_provider.sign_message.return_value = "0xsignature"
    mock_body = {"wallet": MOCK_WALLET_ADDRESS.lower(), "balance_cents": 0}

    with patch("requests.request") as mock_request:
        mock_request.return_value = _mock_response(200, mock_body)

        result = _provider().get_balance(wallet_provider, {})

        parsed_result = json.loads(result)
        assert parsed_result["success"] is True
        assert parsed_result["balance"] == mock_body

        # The signed message follows the service's documented format.
        signed_message = wallet_provider.sign_message.call_args[0][0]
        prefix, wallet, timestamp = signed_message.rsplit(" ", 2)
        assert prefix == "AgentCoffeeBreak balance"
        assert wallet == MOCK_WALLET_ADDRESS.lower()
        assert abs(int(timestamp) - int(time.time())) < 60

        _, kwargs = mock_request.call_args
        assert kwargs["params"]["wallet"] == MOCK_WALLET_ADDRESS
        assert kwargs["params"]["signature"] == "0xsignature"


def test_supports_network_is_true():
    """Test that the hosted provider supports every network."""
    assert _provider().supports_network(Mock()) is True
