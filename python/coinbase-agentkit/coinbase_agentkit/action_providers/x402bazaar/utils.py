"""Utility functions for the x402 Bazaar action provider."""

import json
import math
import re
import time
from typing import Any

import requests

from ..erc20.utils import sanitize_onchain_metadata
from .constants import (
    MAX_PAYMENT_ATOMIC,
    MAX_REASONS,
    MAX_RESPONSE_BYTES,
    MAX_TEXT_LENGTH,
    PAYMENT_NETWORK,
    PAYMENT_RECIPIENT,
    REQUEST_TIMEOUT_SECONDS,
    USDC_BASE_ADDRESS,
)

_VERDICTS = ("SAFE", "CAUTION", "AVOID", "UNKNOWN")
_CONFIDENCE_LEVELS = ("high", "medium", "low")


def payment_policy(version: int, requirements: list[Any]) -> list[Any]:
    """Keep only the one payment this provider may sign.

    That is USDC on Base, to the x402 Bazaar payout address, within the per-call cap. With
    nothing left the x402 client refuses to pay.

    Args:
        version: The protocol version of the 402 challenge.
        requirements: The payment options the server offered.

    Returns:
        list[Any]: The options that may be signed.

    """
    if version != 2:
        return []
    return [
        option
        for option in requirements
        if option.scheme == "exact"
        and option.network == PAYMENT_NETWORK
        and option.asset.lower() == USDC_BASE_ADDRESS.lower()
        and option.pay_to.lower() == PAYMENT_RECIPIENT.lower()
        and re.fullmatch(r"[0-9]+", option.amount) is not None
        and int(option.amount) <= MAX_PAYMENT_ATOMIC
    ]


def read_bounded_json(response: requests.Response) -> Any:
    """Read a JSON body, and give up when it is too large or takes too long.

    Args:
        response: A response that was requested with stream=True.

    Returns:
        Any: The parsed body.

    Raises:
        ValueError: If the body is too large, too slow or not JSON.

    """
    deadline = time.monotonic() + REQUEST_TIMEOUT_SECONDS
    body = b""
    for chunk in response.iter_content(65_536):
        body += chunk
        if len(body) > MAX_RESPONSE_BYTES:
            raise ValueError("Response too large")
        if time.monotonic() > deadline:
            raise ValueError("Response took too long")
    try:
        return json.loads(body)
    except ValueError:
        raise ValueError("Response is not valid JSON") from None


def clean_text(value: Any) -> str | None:
    """Strip control, bidi and zero-width characters from a text and cap its length.

    Args:
        value: A value from the response.

    Returns:
        str | None: The clean text, or None when there is none.

    """
    if not isinstance(value, str):
        return None
    return sanitize_onchain_metadata(value, MAX_TEXT_LENGTH) or None


def parse_verdict(body: Any) -> dict[str, Any] | None:
    """Pick the expected verdict fields out of an answer and drop everything else.

    Args:
        body: The parsed response body; the free tier wraps the verdict in "data".

    Returns:
        dict[str, Any] | None: The verdict, or None when the answer holds none.

    """
    raw = body.get("data", body) if isinstance(body, dict) else None
    if not isinstance(raw, dict) or raw.get("verdict") not in _VERDICTS:
        return None

    confidence = raw.get("confidence")
    reasons = raw.get("reasons")
    size = raw.get("recommendedMaxSizeUsd")
    is_size = isinstance(size, int | float) and not isinstance(size, bool)
    return {
        "verdict": raw["verdict"],
        "confidence": confidence if confidence in _CONFIDENCE_LEVELS else None,
        "headline": clean_text(raw.get("headline")),
        "reasons": [
            text
            for text in map(clean_text, reasons[:MAX_REASONS] if isinstance(reasons, list) else [])
            if text
        ],
        "recommendedMaxSizeUsd": size if is_size and math.isfinite(size) and size >= 0 else None,
    }
