"""HTTP hardening, URL validation, and response sanitization utilities for Triqee."""

import json
import math
import re
from typing import Any
from urllib.parse import urlparse

import requests

from ..erc20.utils import sanitize_onchain_metadata
from .constants import (
    MAX_FIELD_LENGTH,
    MAX_RESPONSE_BYTES,
    MAX_ROUTE_ITEMS,
    MAX_SESSION_TOKEN_LENGTH,
    MAX_SHORT_FIELD_LENGTH,
    MAX_VENUES_ITEMS,
    STREAM_CHUNK_SIZE,
)

_SESSION_TOKEN_PATTERN = re.compile(r"^[A-Za-z0-9._~+/-]+=*$")


def validate_gateway_url(raw_url: str) -> str:
    """Validate and normalize a Triqee gateway URL, requiring HTTPS.

    Args:
        raw_url: Candidate gateway base URL.

    Returns:
        Normalized HTTPS base URL without trailing slash.

    Raises:
        ValueError: If the URL is malformed, non-HTTPS, or includes credentials/query/fragment.

    """
    parsed = urlparse(raw_url)
    if parsed.scheme != "https":
        raise ValueError("Invalid Triqee gateway URL: scheme must be https://.")
    if not parsed.hostname:
        raise ValueError("Invalid Triqee gateway URL: hostname is required.")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("Invalid Triqee gateway URL: embedded credentials are not allowed.")
    if parsed.query or parsed.fragment or parsed.params:
        raise ValueError(
            "Invalid Triqee gateway URL: query parameters and fragments are not allowed."
        )

    normalized_path = parsed.path.rstrip("/")
    return f"https://{parsed.netloc}{normalized_path}"


def sanitize_session_token(token: Any) -> str | None:
    """Validate a session token before sending it in an HTTP header.

    Args:
        token: Candidate session token.

    Returns:
        Sanitized token string if valid, otherwise None.

    """
    if not isinstance(token, str):
        return None
    trimmed = token.strip()
    if (
        not trimmed
        or len(trimmed) > MAX_SESSION_TOKEN_LENGTH
        or not _SESSION_TOKEN_PATTERN.match(trimmed)
    ):
        return None
    return trimmed


def sanitize_error_message(error: Exception) -> str:
    """Sanitize an exception message for safe agent-facing output.

    Args:
        error: Raised exception.

    Returns:
        Sanitized bounded error string.

    """
    sanitized = sanitize_onchain_metadata(str(error), max_length=MAX_FIELD_LENGTH)
    return sanitized or "Unknown error"


def read_bounded_json(
    response: requests.Response,
    max_bytes: int = MAX_RESPONSE_BYTES,
) -> Any:
    """Read and parse a JSON HTTP response body while enforcing a byte size cap.

    Args:
        response: Streaming requests Response object.
        max_bytes: Maximum permitted response body size in bytes.

    Returns:
        Parsed JSON object or list.

    Raises:
        ValueError: If response exceeds max_bytes or contains invalid JSON.

    """
    content_length_header = response.headers.get("Content-Length")
    if content_length_header is not None:
        try:
            content_length = int(content_length_header)
        except ValueError as exc:
            raise ValueError(
                f"Response exceeded maximum allowed size of {max_bytes} bytes."
            ) from exc
        if content_length < 0 or content_length > max_bytes:
            raise ValueError(f"Response exceeded maximum allowed size of {max_bytes} bytes.")

    buffer = bytearray()
    for chunk in response.iter_content(chunk_size=STREAM_CHUNK_SIZE):
        if not chunk:
            continue
        buffer.extend(chunk)
        if len(buffer) > max_bytes:
            raise ValueError(f"Response exceeded maximum allowed size of {max_bytes} bytes.")

    try:
        return json.loads(buffer.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("Gateway returned invalid JSON.") from exc


def fetch_gateway_json(
    url: str,
    headers: dict[str, str],
    timeout_seconds: int,
    max_bytes: int = MAX_RESPONSE_BYTES,
    parse_statuses: tuple[int, ...] = (200,),
) -> tuple[int, Any]:
    """Perform a hardened streaming GET request with disabled redirects and bounded JSON parsing.

    Args:
        url: Request URL.
        headers: Request headers.
        timeout_seconds: Explicit timeout in seconds.
        max_bytes: Maximum permitted response size in bytes.
        parse_statuses: HTTP status codes whose JSON bodies should be parsed.

    Returns:
        Tuple of (status_code, parsed_json_or_none).

    Raises:
        ValueError: On redirects, oversize responses, or invalid JSON.

    """
    with requests.get(
        url,
        headers=headers,
        timeout=timeout_seconds,
        allow_redirects=False,
        stream=True,
    ) as response:
        status_code = response.status_code
        if 300 <= status_code < 400:
            raise ValueError(f"Redirects are not allowed (HTTP {status_code}).")
        if status_code in parse_statuses:
            return status_code, read_bounded_json(response, max_bytes=max_bytes)
        return status_code, None


def _is_finite_number(value: Any) -> bool:
    """Return True if value is a finite int or float (excluding bool)."""
    return isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value)


def _pick_allowed_fields(
    source: dict[str, Any],
    *,
    strings: tuple[tuple[str, int], ...] = (),
    numbers: tuple[str, ...] = (),
    booleans: tuple[str, ...] = (),
    string_arrays: tuple[tuple[str, int, int], ...] = (),
) -> dict[str, Any]:
    """Pick and sanitize only allowlisted typed fields from an untrusted mapping."""
    result: dict[str, Any] = {}

    for key, max_len in strings:
        value = source.get(key)
        if isinstance(value, str):
            result[key] = sanitize_onchain_metadata(value, max_length=max_len)

    for key in numbers:
        value = source.get(key)
        if _is_finite_number(value):
            result[key] = value

    for key in booleans:
        value = source.get(key)
        if isinstance(value, bool):
            result[key] = value

    for key, max_items, max_item_len in string_arrays:
        value = source.get(key)
        if isinstance(value, list):
            result[key] = [
                sanitize_onchain_metadata(item, max_length=max_item_len)
                for item in value[:max_items]
                if isinstance(item, str)
            ]

    return result


def sanitize_leadlag_response(raw: Any) -> dict[str, Any]:
    """Allowlist and sanitize a lead-lag divergence gateway payload.

    Args:
        raw: Untrusted parsed JSON payload.

    Returns:
        Sanitized dictionary containing only allowlisted fields.

    """
    if not isinstance(raw, dict):
        raise ValueError("Gateway returned an unexpected lead-lag response format.")

    sanitized = _pick_allowed_fields(
        raw,
        strings=(
            ("status", MAX_SHORT_FIELD_LENGTH),
            ("alpha_package", MAX_FIELD_LENGTH),
            ("timestamp_utc", MAX_SHORT_FIELD_LENGTH),
            ("timestamp", MAX_SHORT_FIELD_LENGTH),
            ("pair", MAX_SHORT_FIELD_LENGTH),
            ("signal", MAX_SHORT_FIELD_LENGTH),
            ("direction", MAX_SHORT_FIELD_LENGTH),
        ),
        numbers=("spread_bps", "net_alpha_bps", "confidence", "latency_ms", "timestamp"),
    )

    nested_data = raw.get("data")
    if isinstance(nested_data, dict):
        sanitized["data"] = _pick_allowed_fields(
            nested_data,
            strings=(
                ("pair", MAX_SHORT_FIELD_LENGTH),
                ("signal", MAX_SHORT_FIELD_LENGTH),
                ("direction", MAX_SHORT_FIELD_LENGTH),
                ("venue", MAX_SHORT_FIELD_LENGTH),
                ("status", MAX_SHORT_FIELD_LENGTH),
                ("timestamp_utc", MAX_SHORT_FIELD_LENGTH),
                ("timestamp", MAX_SHORT_FIELD_LENGTH),
            ),
            numbers=(
                "cex_price",
                "dex_price",
                "spread_bps",
                "net_alpha_bps",
                "eth_spread_bps",
                "net_eth_alpha_bps",
                "btc_spread_bps",
                "net_btc_alpha_bps",
                "cbbtc_spread_bps",
                "net_cbbtc_alpha_bps",
                "confidence",
                "latency_ms",
                "timestamp",
            ),
        )

    return sanitized


def sanitize_payment_challenge(raw: Any) -> dict[str, Any]:
    """Allowlist and sanitize an RFC-402 payment challenge payload.

    Args:
        raw: Untrusted parsed JSON payload.

    Returns:
        Sanitized payment challenge dictionary.

    """
    if not isinstance(raw, dict):
        return {}

    return _pick_allowed_fields(
        raw,
        strings=(
            ("error", MAX_SHORT_FIELD_LENGTH),
            ("asset", MAX_SHORT_FIELD_LENGTH),
            ("currency", MAX_SHORT_FIELD_LENGTH),
            ("network", MAX_SHORT_FIELD_LENGTH),
            ("recipient", MAX_FIELD_LENGTH),
            ("pay_to", MAX_FIELD_LENGTH),
            ("expires_at", MAX_SHORT_FIELD_LENGTH),
            ("nonce", MAX_FIELD_LENGTH),
            ("payment_id", MAX_FIELD_LENGTH),
        ),
        numbers=("price_usd", "amount", "chain_id"),
    )


def sanitize_simulation_response(raw: Any) -> dict[str, Any]:
    """Allowlist and sanitize a FlashFlow arbitrage simulation payload.

    Args:
        raw: Untrusted parsed JSON payload.

    Returns:
        Sanitized simulation result dictionary.

    """
    if not isinstance(raw, dict):
        raise ValueError("Gateway returned an unexpected simulation response format.")

    return _pick_allowed_fields(
        raw,
        strings=(
            ("status", MAX_SHORT_FIELD_LENGTH),
            ("corridor", MAX_SHORT_FIELD_LENGTH),
            ("pair", MAX_SHORT_FIELD_LENGTH),
            ("router_contract", MAX_FIELD_LENGTH),
            ("timestamp_utc", MAX_SHORT_FIELD_LENGTH),
            ("timestamp", MAX_SHORT_FIELD_LENGTH),
        ),
        numbers=(
            "tranche",
            "notional_usd",
            "estimated_profit_usd",
            "estimated_profit_bps",
            "net_profit_usd",
            "net_profit_bps",
            "spread_bps",
            "gas_estimate_usd",
            "slippage_bps",
            "timestamp",
        ),
        booleans=("profitable", "revert_safe"),
        string_arrays=(
            ("route", MAX_ROUTE_ITEMS, MAX_SHORT_FIELD_LENGTH),
            ("venues", MAX_ROUTE_ITEMS, MAX_SHORT_FIELD_LENGTH),
        ),
    )


def sanitize_venues_response(raw: Any, asset_class_filter: str) -> dict[str, Any]:
    """Allowlist, sanitize, and filter live B20 institutional carry venue entries.

    Args:
        raw: Untrusted parsed JSON payload from `/api/v1/router/venues`.
        asset_class_filter: Asset class filter (`TREASURY`, `REPO`, `EQUITY`, or `ALL`).

    Returns:
        Sanitized response dictionary with filtered live assets.

    """
    raw_items: Any = None
    metadata: dict[str, Any] = {}

    if isinstance(raw, list):
        raw_items = raw
    elif isinstance(raw, dict):
        for candidate_key in ("whitelisted_assets", "venues", "assets"):
            if candidate_key in raw:
                raw_items = raw[candidate_key]
                break
        metadata = _pick_allowed_fields(
            raw,
            strings=(
                ("timestamp_utc", MAX_SHORT_FIELD_LENGTH),
                ("network", MAX_SHORT_FIELD_LENGTH),
                ("router_contract", MAX_FIELD_LENGTH),
            ),
        )

    if not isinstance(raw_items, list):
        raise ValueError("Gateway returned an unexpected B20 venues response format.")

    sanitized_items = [
        _pick_allowed_fields(
            item,
            strings=(
                ("asset_symbol", MAX_SHORT_FIELD_LENGTH),
                ("asset_name", MAX_FIELD_LENGTH),
                ("asset_class", MAX_SHORT_FIELD_LENGTH),
                ("venue", MAX_SHORT_FIELD_LENGTH),
                ("underlying_yield_apy", MAX_SHORT_FIELD_LENGTH),
                ("morpho_borrow_apy", MAX_SHORT_FIELD_LENGTH),
                ("compliance_standard", MAX_FIELD_LENGTH),
                ("flashflow_router", MAX_FIELD_LENGTH),
                ("settlement_sla", MAX_SHORT_FIELD_LENGTH),
                ("status", MAX_SHORT_FIELD_LENGTH),
            ),
            numbers=("positive_carry_bps", "spread_bps", "tvl_usd", "liquidity_usd"),
            booleans=("whitelisted",),
        )
        for item in raw_items[:MAX_VENUES_ITEMS]
        if isinstance(item, dict)
    ]

    normalized_filter = asset_class_filter.upper()
    if normalized_filter == "ALL":
        filtered_items = sanitized_items
    else:
        filtered_items = [
            item
            for item in sanitized_items
            if isinstance(item.get("asset_class"), str)
            and item["asset_class"].upper() == normalized_filter
        ]

    return {
        **metadata,
        "whitelisted_assets": filtered_items,
    }
