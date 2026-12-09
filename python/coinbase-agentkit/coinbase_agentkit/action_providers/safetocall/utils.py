"""Utilities for the SafeToCall action provider."""

from __future__ import annotations

import base64
import json
from datetime import datetime, timezone
from typing import Any

from .constants import FREE_TIER_MESSAGE_PREFIX, MAX_EVIDENCE, VERDICT_MEANING, VERDICTS


def normalize_verdict(raw: Any) -> tuple[str | None, str | None]:
    """Check an API verdict against no_flags_found | caution | stop.

    Any other value (including "safe") is unrecognized: the answer has no usable verdict and is
    never treated as no_flags_found.

    Args:
        raw: The verdict value from the API answer

    Returns:
        (verdict or None, raw value when it was not recognized)

    """
    if not isinstance(raw, str):
        return None, None
    if raw in VERDICTS:
        return raw, None
    return None, raw


def malformed_reason(answer: dict[str, Any]) -> str | None:
    """Return why an answer cannot be used as a verdict, or None when it is well formed.

    not_checked is mandatory and never empty; a token answer is no_flags_found only when
    token.checks_passed is true.

    Args:
        answer: The API answer

    Returns:
        The reason the answer is malformed, or None

    """
    not_checked = answer.get("not_checked")
    if not isinstance(not_checked, list) or not not_checked:
        return "not_checked missing or empty"
    token = answer.get("token")
    if (
        answer.get("verdict") == "no_flags_found"
        and isinstance(token, dict)
        and token.get("checks_passed") is not True
    ):
        return "verdict no_flags_found on a token answer without token.checks_passed true"
    return None


def utc_day(now: datetime | None = None) -> str:
    """Return the UTC day (YYYY-MM-DD) used by the free tier.

    Args:
        now: Optional datetime (defaults to now)

    Returns:
        The UTC day string

    """
    return (now or datetime.now(timezone.utc)).astimezone(timezone.utc).strftime("%Y-%m-%d")


def free_tier_message(checksummed_address: str, day: str) -> str:
    """Build the free-tier message that is signed with EIP-191 personal_sign.

    Args:
        checksummed_address: EIP-55 checksummed signer address
        day: UTC day (YYYY-MM-DD)

    Returns:
        The message to sign

    """
    return f"{FREE_TIER_MESSAGE_PREFIX}|{checksummed_address}|{day}"


def build_check_url(api_base_url: str, chain_id: int, address: str, days: int | None) -> str:
    """Build the URL of a contract check.

    Args:
        api_base_url: API base URL
        chain_id: EVM chain id
        address: Contract address
        days: Optional look-back window in days

    Returns:
        The request URL

    """
    url = f"{api_base_url.rstrip('/')}/v1/contract/{chain_id}/{address}"
    return url if days is None else f"{url}?days={days}"


def parse_payment_required(header_value: str | None, body_text: str) -> dict[str, Any] | None:
    """Parse x402 payment requirements from a 402 response (header first, then body).

    Args:
        header_value: Value of the PAYMENT-REQUIRED header, if any
        body_text: Response body text

    Returns:
        The payment requirements, or None when none could be parsed

    """
    if header_value:
        try:
            return json.loads(base64.b64decode(header_value).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            pass
    try:
        body = json.loads(body_text)
    except ValueError:
        return None
    if isinstance(body, dict) and ("accepts" in body or "x402Version" in body):
        return body
    return None


def summarize_payment_options(required: dict[str, Any] | None) -> list[dict[str, Any]]:
    """Keep the readable fields of each payment option.

    Args:
        required: Parsed payment requirements

    Returns:
        A compact list of payment options

    """
    if not required or not isinstance(required.get("accepts"), list):
        return []
    return [
        {
            "scheme": option.get("scheme"),
            "network": option.get("network"),
            "asset": option.get("asset"),
            "amount": option.get("amount", option.get("maxAmountRequired")),
            "payTo": option.get("payTo"),
        }
        for option in required["accepts"]
        if isinstance(option, dict)
    ]


def parse_body(text: str) -> Any:
    """Parse a response body as JSON, falling back to the raw text.

    Args:
        text: Response body

    Returns:
        Parsed JSON or the original text

    """
    try:
        return json.loads(text)
    except ValueError:
        return text


def normalize_evidence(raw: Any) -> list[dict[str, str]]:
    """Return evidence links as {label, what, url} (label == what, as the server sends them).

    label is read first, then what (answers made before 2026-12-09 carry only what). Entries
    that are not objects are dropped.

    Args:
        raw: The evidence value from the API answer

    Returns:
        The evidence links

    """
    if not isinstance(raw, list):
        return []
    out: list[dict[str, str]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        label = item.get("label")
        if not isinstance(label, str):
            label = item.get("what") if isinstance(item.get("what"), str) else ""
        url = item.get("url") if isinstance(item.get("url"), str) else ""
        out.append({"label": label, "what": label, "url": url})
    return out


def format_answer(
    answer: dict[str, Any], chain_id: int, address: str, days: int | None
) -> dict[str, Any]:
    """Format a SafeToCall answer for the agent (fail closed on unusable answers).

    The verdict is None (no usable verdict) when the server value is not one of
    no_flags_found | caution | stop or when the answer is malformed; the server value is then
    kept as verdict_as_returned.

    Args:
        answer: The API answer
        chain_id: EVM chain id of the request
        address: Contract address of the request
        days: Look-back window of the request, if given

    Returns:
        The formatted answer

    """
    verdict, as_returned = normalize_verdict(answer.get("verdict"))
    malformed = malformed_reason(answer)
    if malformed is not None and verdict is not None:
        verdict, as_returned = None, verdict
    evidence = normalize_evidence(answer.get("evidence"))
    rest = {
        k: v for k, v in answer.items() if k not in ("verdict", "reason", "evidence", "not_checked")
    }
    out: dict[str, Any] = {"verdict": verdict}
    if as_returned is not None:
        out["verdict_as_returned"] = as_returned
    if malformed is not None:
        out["malformed"] = malformed
    if verdict:
        out["verdict_meaning"] = VERDICT_MEANING[verdict]
    elif malformed is not None:
        out["verdict_meaning"] = f"answer malformed ({malformed}); treated as no verdict"
    else:
        out["verdict_meaning"] = "verdict missing or not recognized; treated as no verdict"
    out["reason"] = answer.get("reason")
    out["request"] = {"chain_id": chain_id, "address": address, "days": days}
    not_checked = answer.get("not_checked")
    out["not_checked"] = not_checked if isinstance(not_checked, list) else []
    out["evidence"] = evidence[:MAX_EVIDENCE]
    if len(evidence) > MAX_EVIDENCE:
        out["evidence_truncated"] = len(evidence) - MAX_EVIDENCE
    # Everything else (checked_at_block, verdict_signals, unknowns, token, pending_changes,
    # billing, signature, ...) is passed through unchanged under its schema name.
    out.update(rest)
    return out
