"""Utilities for the SafeToCall action provider."""

from __future__ import annotations

import base64
import json
import re
from datetime import datetime, timezone
from typing import Any

from .answer_fields import ANSWER_FIELDS, NOT_CHECKED_FIELD, REASON_FIELD
from .constants import (
    FREE_TIER_MESSAGE_PREFIX,
    MAX_EVIDENCE,
    MAX_PAYMENT_OPTIONS,
    MAX_TEXT_LENGTH,
    VERDICT_MEANING,
    VERDICTS,
)
from .sanitize import (
    ListField,
    OmittedCounts,
    address as address_reader,
    clean_text,
    fields,
    identifier,
    matching,
    new_omitted_counts,
    read_list,
)

# https only, a host name with a top-level domain, no credentials, no whitespace, quotes, brackets or
# non-ASCII characters, at most 300 characters.
_EVIDENCE_URL_REGEX = re.compile(
    r"(?=.{1,300}$)https://(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+"
    r"[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?::[0-9]{1,5})?"
    r"(?:[/?#][A-Za-z0-9._~:/?#@!$&*+,;=%-]*)?"
)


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


def _is_for_other_target(answer: dict[str, Any], chain_id: int, address: str) -> bool:
    """Check whether an answer names another address or chain than the one that was asked about.

    Looks at the answer itself, its query block and its signed message, as far as they are present.
    """
    places = [answer, answer.get("query")]
    signature = answer.get("signature")
    if isinstance(signature, dict) and isinstance(signature.get("message"), str):
        places.append(parse_body(signature["message"]))
    for place in places:
        if not isinstance(place, dict):
            continue
        other = place.get("address")
        if other is not None and not (isinstance(other, str) and other.lower() == address.lower()):
            return True
        other = place.get("chain_id")
        if other is not None and (isinstance(other, bool) or other != chain_id):
            return True
    return False


def malformed_reason(
    answer: Any, chain_id: int | None = None, address: str | None = None
) -> str | None:
    """Return why an answer cannot be used as a verdict, or None when it is well formed.

    reason and not_checked are mandatory and need readable text; the sections a verdict rests on
    need the right type; a token answer is no_flags_found only when token.checks_passed is true, and
    an unfinished check (complete present and not true) is never no_flags_found.

    Args:
        answer: The API answer
        chain_id: EVM chain id of the request, to check that the answer is about the same target
        address: Contract address of the request

    Returns:
        The reason the answer is malformed, or None

    """
    if not isinstance(answer, dict):
        return "answer is not a JSON object"
    if (
        chain_id is not None
        and address is not None
        and _is_for_other_target(answer, chain_id, address)
    ):
        return "answer is for a different address or chain than requested"
    scratch = new_omitted_counts()
    if not read_list(answer.get("not_checked"), NOT_CHECKED_FIELD, scratch)[0]:
        return "not_checked missing or empty"
    if REASON_FIELD(answer.get("reason"), scratch) is None:
        return "reason missing or empty"
    for key in ("unknowns", "verdict_signals"):
        if answer.get(key) is not None and not isinstance(answer[key], list):
            return f"{key} is not a list"
    for key in ("flags", "pending_changes", "token"):
        if answer.get(key) is not None and not isinstance(answer[key], dict):
            return f"{key} is not an object"
    if answer.get("verdict") == "no_flags_found":
        token = answer.get("token")
        if isinstance(token, dict) and token.get("checks_passed") is not True:
            return "verdict no_flags_found on a token answer without token.checks_passed true"
        if "complete" in answer and answer["complete"] is not True:
            return "verdict no_flags_found on an unfinished check (complete is not true)"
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
            decoded = parse_body(base64.b64decode(header_value).decode("utf-8"))
            if isinstance(decoded, dict):
                return decoded
        except ValueError:
            pass
    body = parse_body(body_text)
    if isinstance(body, dict) and ("accepts" in body or "x402Version" in body):
        return body
    return None


_PAYMENT_OPTION_FIELD = ListField(
    fields(
        {
            "scheme": identifier,
            "network": identifier,
            "asset": address_reader,
            "amount": matching(r"[0-9]{1,78}"),
            "payTo": address_reader,
        }
    ),
    MAX_PAYMENT_OPTIONS,
)


def summarize_payment_options(
    required: dict[str, Any] | None,
) -> tuple[list[dict[str, Any]], int]:
    """Keep the readable fields of each payment option, each in its expected format (None otherwise).

    Args:
        required: Parsed payment requirements

    Returns:
        A bounded list of payment options and the number left out

    """
    if not required or not isinstance(required.get("accepts"), list):
        return [], 0
    options = []
    for option in required["accepts"]:
        if isinstance(option, dict):
            amount = option.get("amount")
            option = {
                "scheme": option.get("scheme"),
                "network": option.get("network"),
                "asset": option.get("asset"),
                "amount": option.get("maxAmountRequired") if amount is None else amount,
                "payTo": option.get("payTo"),
            }
        options.append(option)
    return read_list(options, _PAYMENT_OPTION_FIELD, new_omitted_counts())


def _reject_constant(name: str) -> Any:
    """Refuse NaN and Infinity, which are not JSON."""
    raise ValueError(f"{name} is not JSON")


def parse_body(text: str) -> Any:
    """Parse a text as JSON, falling back to the text itself.

    Args:
        text: The text

    Returns:
        Parsed JSON or the original text

    """
    try:
        return json.loads(text, parse_constant=_reject_constant)
    except (ValueError, RecursionError):
        return text


def error_details(body_text: str) -> dict[str, Any] | str | None:
    """Keep the readable part of an error body.

    Args:
        body_text: The response body

    Returns:
        The cleaned and bounded error, message and detail texts of a JSON object (other fields are
        counted in fields_omitted), or a cleaned and bounded text, or None

    """
    body = parse_body(body_text)
    if not isinstance(body, dict):
        return clean_text(body_text, MAX_TEXT_LENGTH)
    details: dict[str, Any] = {}
    for key in ("error", "message", "detail"):
        value = body.get(key)
        cleaned = clean_text(value, MAX_TEXT_LENGTH) if isinstance(value, str) else None
        if cleaned is not None:
            details[key] = cleaned
    left = len(body) - len(details)
    if left > 0:
        details["fields_omitted"] = left
    return details


def normalize_evidence(
    raw: Any, omitted: OmittedCounts | None = None
) -> tuple[list[dict[str, str | None]], int, int]:
    """Return evidence links as {label, what, url} (label == what, as the server sends them).

    label is read first, then what (answers made before 2026-12-09 carry only what). Labels are
    cleaned; a link that is not a well-formed https URL becomes None. Entries that are not objects,
    and entries over the maximum, are left out and counted.

    Args:
        raw: The evidence value from the API answer
        omitted: Counts to update

    Returns:
        The evidence links, the number of entries left out and the number of links removed

    """
    if raw is None:
        return [], 0, 0

    def read_entry(item: Any, counts: OmittedCounts) -> dict[str, str | None] | None:
        if not isinstance(item, dict):
            counts["invalid_values"] += 1
            return None
        counts["fields"] += sum(1 for key in item if key not in ("label", "what", "url"))
        label = item.get("label")
        if not isinstance(label, str):
            label = item.get("what")
        label = clean_text(label, 100, counts) if isinstance(label, str) else None
        url = item.get("url")
        if not isinstance(url, str) or _EVIDENCE_URL_REGEX.fullmatch(url) is None:
            url = None
        return {"label": label, "what": label, "url": url}

    counts = new_omitted_counts() if omitted is None else omitted
    evidence, left = read_list(raw, ListField(read_entry, MAX_EVIDENCE), counts)
    return evidence, left, sum(1 for entry in evidence if entry["url"] is None)


def _describe_unused_verdict(raw: str) -> str:
    """Describe a server verdict that is not used.

    It never repeats a value that only looks like a real verdict once invisible characters are
    removed.
    """
    cleaned = clean_text(raw, 40)
    if cleaned is None or (cleaned != raw and cleaned in VERDICTS):
        return "(unreadable: unexpected characters)"
    return cleaned


def format_answer(answer: Any, chain_id: int, address: str, days: int | None) -> dict[str, Any]:
    """Format a SafeToCall answer for the agent (fail closed on unusable answers).

    Only the fields listed in answer_fields.py are shown, each checked by type or format; texts are
    cleaned and bounded. What is left out is always visible: <list>_omitted next to a shortened list
    and the counts in omitted. The verdict is None (no usable verdict) when the server value is not
    one of no_flags_found | caution | stop (exact match, before any cleaning) or when the answer is
    malformed; the server value is then kept as verdict_as_returned.

    Args:
        answer: The API answer
        chain_id: EVM chain id of the request
        address: Contract address of the request
        days: Look-back window of the request, if given

    Returns:
        The formatted answer

    """
    malformed = malformed_reason(answer, chain_id, address)
    rest = dict(answer) if isinstance(answer, dict) else {}
    verdict, as_returned = normalize_verdict(rest.pop("verdict", None))
    if malformed is not None and verdict is not None:
        verdict, as_returned = None, verdict
    has_complete = "complete" in rest
    complete = rest.pop("complete", None)

    out: dict[str, Any] = {"verdict": verdict}
    if as_returned is not None:
        out["verdict_as_returned"] = _describe_unused_verdict(as_returned)
    if malformed is not None:
        out["malformed"] = malformed
    if verdict:
        out["verdict_meaning"] = VERDICT_MEANING[verdict]
    elif malformed is not None:
        out["verdict_meaning"] = f"answer malformed ({malformed}); treated as no verdict"
    else:
        out["verdict_meaning"] = "verdict missing or not recognized; treated as no verdict"
    if has_complete:
        if complete is not True:
            out["verdict_meaning"] += (
                " The check was not finished (complete is not true): check again."
            )
        out["complete"] = complete if isinstance(complete, bool) else None

    omitted = new_omitted_counts()
    evidence, truncated, links_removed = normalize_evidence(rest.pop("evidence", None), omitted)
    facts = fields(ANSWER_FIELDS)(rest, omitted)
    out["reason"] = facts.pop("reason", None)
    out["request"] = {"chain_id": chain_id, "address": address, "days": days}
    out["not_checked"] = facts.pop("not_checked", None) or []
    if "not_checked_omitted" in facts:
        out["not_checked_omitted"] = facts.pop("not_checked_omitted")
    out["evidence"] = evidence
    if truncated:
        out["evidence_truncated"] = truncated
    if links_removed:
        out["evidence_links_removed"] = links_removed
    out.update(facts)
    out["omitted"] = omitted
    return out
