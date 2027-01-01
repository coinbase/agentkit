"""Regression tests for #1752: make_http_request must not follow redirects.

A registered service must not be able to redirect the request to an unregistered origin.
"""

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import Mock

import pytest

from coinbase_agentkit.action_providers.x402.schemas import X402Config
from coinbase_agentkit.action_providers.x402.x402_action_provider import x402_action_provider
from coinbase_agentkit.network import Network
from coinbase_agentkit.wallet_providers.evm_wallet_provider import EvmWalletProvider


class _Server:
    """A local HTTP server that records the requests it receives."""

    def __init__(self, handler_fn):
        self.hits: list[str] = []
        hits = self.hits

        class Handler(BaseHTTPRequestHandler):
            def _handle(self):
                hits.append(f"{self.command} {self.path}")
                handler_fn(self)

            do_GET = _handle  # noqa: N815 - name required by BaseHTTPRequestHandler
            do_POST = _handle  # noqa: N815 - name required by BaseHTTPRequestHandler

            def log_message(self, *args):
                pass

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.origin = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join()


def _json(handler, status, payload):
    body = json.dumps(payload).encode()
    handler.send_response(status)
    handler.send_header("content-type", "application/json")
    handler.send_header("content-length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


def _redirect(handler, status, location):
    handler.send_response(status)
    handler.send_header("location", location)
    handler.send_header("content-length", "0")
    handler.end_headers()


@pytest.fixture
def servers():
    """Start an unregistered server and a registered server that can redirect to it."""
    unregistered = _Server(
        lambda h: _json(h, 200, {"body": "from unregistered origin"}),
    )

    def registered_handler(h):
        if h.path == "/redirect":
            _redirect(h, 302, f"{unregistered.origin}/secret")
        elif h.path == "/same-origin-redirect":
            _redirect(h, 307, "/ok")
        elif h.path == "/retry-redirect":
            if h.command == "GET":
                _json(h, 404, {"error": "not found"})
            else:
                _redirect(h, 302, f"{unregistered.origin}/secret")
        else:
            _json(h, 200, {"body": "from registered origin"})

    registered = _Server(registered_handler)
    yield registered, unregistered
    registered.close()
    unregistered.close()


@pytest.fixture
def wallet():
    """Create a mock wallet provider."""
    mock = Mock(spec=EvmWalletProvider)
    mock.get_network.return_value = Network(
        chain_id="84532", network_id="base-sepolia", protocol_family="evm"
    )
    return mock


def _call(registered, wallet, path, method="GET"):
    provider = x402_action_provider(X402Config(registered_services=[registered.origin]))
    return json.loads(
        provider.make_http_request(wallet, {"url": f"{registered.origin}{path}", "method": method})
    )


def test_make_http_request_returns_registered_response(servers, wallet):
    """A normal response from a registered service is returned unchanged."""
    registered, _ = servers
    response = _call(registered, wallet, "/ok")

    assert response["status"] == 200
    assert response["data"] == {"body": "from registered origin"}


def test_make_http_request_does_not_follow_redirect_to_unregistered_origin(servers, wallet):
    """A redirect from a registered service to an unregistered origin is not followed."""
    registered, unregistered = servers
    response = _call(registered, wallet, "/redirect")

    assert response["status"] == 302
    assert "from unregistered origin" not in json.dumps(response)
    assert unregistered.hits == []
    assert registered.hits == ["GET /redirect"]


def test_make_http_request_404_retry_does_not_follow_redirect(servers, wallet):
    """The retry with the other method after a 404 does not follow redirects either."""
    registered, unregistered = servers
    response = _call(registered, wallet, "/retry-redirect")

    assert response["status"] == 302
    assert response["method"] == "POST"
    assert "from unregistered origin" not in json.dumps(response)
    assert unregistered.hits == []
    assert registered.hits == ["GET /retry-redirect", "POST /retry-redirect"]


def test_make_http_request_does_not_follow_same_origin_redirect(servers, wallet):
    """Same-origin redirects are returned without being followed."""
    registered, _ = servers
    response = _call(registered, wallet, "/same-origin-redirect")

    assert response["status"] == 307
    assert registered.hits == ["GET /same-origin-redirect"]
