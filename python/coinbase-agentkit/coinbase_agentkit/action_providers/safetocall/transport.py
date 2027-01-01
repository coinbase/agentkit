"""HTTP and payment guards for the SafeToCall action provider."""

from __future__ import annotations

import io
import re
import time
from collections.abc import Callable
from typing import Any
from urllib.parse import urlsplit

import requests
from requests.adapters import HTTPAdapter
from x402.http.clients.requests import x402HTTPAdapter

from .constants import (
    MAX_HEADER_CHARS,
    MAX_RESPONSE_BYTES,
    PAYMENT_ASSET,
    PAYMENT_NETWORKS,
    PAYMENT_RECIPIENT,
)

# Lower-case scheme, host (name, IPv4 or bracketed IPv6), optional port and path. No credentials,
# query, fragment, whitespace, backslash or non-ASCII character.
_API_BASE_URL_REGEX = re.compile(
    r"https://(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])"
    r"(?::[0-9]{1,5})?(?:/[A-Za-z0-9._~%/-]*)?"
)
# Small, so that one compressed chunk cannot unpack to much more than the limit.
_CHUNK_BYTES = 4096


class SafeToCallTransportError(Exception):
    """Raised when a response is a redirect or too large to read."""


def validate_api_base_url(url: str) -> str:
    """Validate the API base URL.

    The free-tier signature and payments are sent to this host, so only a plain https:// URL is
    accepted.

    Args:
        url: The configured base URL

    Returns:
        The same URL

    Raises:
        ValueError: If the URL is anything else

    """
    valid = isinstance(url, str) and _API_BASE_URL_REGEX.fullmatch(url) is not None
    if valid:
        try:
            # Raises for a port out of range or a malformed IPv6 address.
            _ = urlsplit(url).port
        except ValueError:
            valid = False
    if not valid:
        # The value is not repeated: it can hold credentials.
        raise ValueError(
            "Invalid SafeToCall API base URL (api_base_url or SAFETOCALL_API_URL): it must start "
            "with https:// and have no credentials, query, fragment or whitespace"
        )
    return url


def _read_capped_body(response: requests.Response, timeout_seconds: float) -> bytes:
    """Read a body up to MAX_RESPONSE_BYTES and stop there, whatever content-length says."""
    deadline = time.monotonic() + timeout_seconds
    body = bytearray()
    for chunk in response.iter_content(chunk_size=_CHUNK_BYTES):
        if len(body) + len(chunk) > MAX_RESPONSE_BYTES:
            raise SafeToCallTransportError(
                f"SafeToCall response too large (over {MAX_RESPONSE_BYTES} bytes); no verdict"
            )
        body.extend(chunk)
        if time.monotonic() > deadline:
            raise requests.Timeout(f"body not complete after {timeout_seconds} s")
    return bytes(body)


def guard_response(response: requests.Response, timeout_seconds: float) -> requests.Response:
    """Refuse redirects and buffer a bounded body before anything decodes or parses it.

    Args:
        response: A response whose body was not read yet (or was buffered by this function)
        timeout_seconds: Longest time for reading the body

    Returns:
        The same response with its body buffered

    Raises:
        SafeToCallTransportError: If it is a redirect, was reached through one, or is too large

    """
    try:
        history = getattr(response, "history", None)
        if 300 <= response.status_code < 400 or (isinstance(history, list) and history):
            raise SafeToCallTransportError(
                "SafeToCall answered with a redirect; it was not followed (no verdict)"
            )
        for name in ("payment-required", "x-payment-required"):
            if len(response.headers.get(name) or "") > MAX_HEADER_CHARS:
                raise SafeToCallTransportError(
                    f"SafeToCall {name} header too large (over {MAX_HEADER_CHARS} characters); "
                    "no verdict"
                )
        body = _read_capped_body(response, timeout_seconds)
    finally:
        response.close()
    # The body is decoded and buffered: later readers (requests, x402) get these bytes.
    response._content = body
    response.raw = io.BytesIO(body)
    for name in ("content-encoding", "content-length"):
        response.headers.pop(name, None)
    return response


def guarded_get(
    session: Any, url: str, headers: dict[str, str], timeout_seconds: float
) -> requests.Response:
    """Send a GET request without following redirects and with a bounded response.

    Args:
        session: The requests module or a requests-compatible session
        url: The URL
        headers: Request headers
        timeout_seconds: Request timeout

    Returns:
        The guarded response

    """

    def guard(response: requests.Response, *_: Any, **__: Any) -> requests.Response:
        return guard_response(response, timeout_seconds)

    response = session.get(
        url,
        headers=headers,
        timeout=timeout_seconds,
        allow_redirects=False,
        stream=True,
        # Runs before requests looks at a redirect, whose body it would otherwise read in full.
        hooks={"response": guard},
    )
    # Again for sessions that do not run hooks.
    return guard_response(response, timeout_seconds)


class _GuardedAdapter(HTTPAdapter):
    """HTTPAdapter whose responses all pass guard_response."""

    timeout_seconds: float

    def send(
        self,
        request: requests.PreparedRequest,
        stream: bool = False,
        timeout: Any = None,
        verify: bool | str = True,
        cert: Any = None,
        proxies: Any = None,
    ) -> requests.Response:
        """Send one request (always streamed) and guard its response."""
        response = super().send(
            request, stream=True, timeout=timeout, verify=verify, cert=cert, proxies=proxies
        )
        return guard_response(response, self.timeout_seconds)


class _PayingAdapter(x402HTTPAdapter, _GuardedAdapter):  # type: ignore[misc]
    """x402 adapter on top of _GuardedAdapter: the 402 answer and the paid retry are guarded."""


def build_paying_session(http_client: Any, timeout_seconds: float) -> requests.Session:
    """Build a session that answers HTTP 402 with an x402 payment.

    Args:
        http_client: The x402HTTPClientSync that selects and signs the payment
        timeout_seconds: Longest time for reading one body

    Returns:
        The session

    """
    adapter = _PayingAdapter(http_client)
    adapter.timeout_seconds = timeout_seconds
    session = requests.Session()
    session.mount("https://", adapter)
    return session


def _is_address(value: Any, expected: str) -> bool:
    """Compare two hex addresses without regard to letter case."""
    return isinstance(value, str) and value.lower() == expected.lower()


def is_pinned_payment_option(x402_version: int, option: Any) -> bool:
    """Check a payment option of a 402 answer against the pinned payment.

    Pinned are scheme exact as a plain USDC transfer authorization on Base, to SafeToCall's
    receiving address. Nothing here is taken from the server.

    Args:
        x402_version: The x402 version of the 402 answer
        option: The payment requirements model

    Returns:
        True when the option may be paid

    """
    extra = option.extra or {}
    return (
        option.scheme == "exact"
        and x402_version in PAYMENT_NETWORKS
        and option.network == PAYMENT_NETWORKS[x402_version]
        and _is_address(option.asset, PAYMENT_ASSET)
        and _is_address(option.pay_to, PAYMENT_RECIPIENT)
        and extra.get("assetTransferMethod") in (None, "eip3009")
        and extra.get("paymentFlow") in (None, "authorization")
    )


def require_payable_option(is_payable: Callable[[int, Any], bool]) -> Callable[[Any], None]:
    """Build an x402 hook that gives a clear error when no option may be paid.

    Args:
        is_payable: Check of one option, given the x402 version

    Returns:
        The hook; it runs before the client selects or signs anything

    """

    def hook(context: Any) -> None:
        required = context.payment_required
        if not any(is_payable(required.x402_version, option) for option in required.accepts):
            raise SafeToCallTransportError(
                "No payment option matches the pinned payment (USDC on Base to SafeToCall's "
                "address, from a wallet on Base); nothing was signed or paid"
            )

    return hook
