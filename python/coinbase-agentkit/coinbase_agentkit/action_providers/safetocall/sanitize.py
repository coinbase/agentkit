"""Typed, bounded reading of untrusted values for the SafeToCall action provider."""

from __future__ import annotations

import math
import re
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from ..erc20.utils import sanitize_onchain_metadata

# Largest integer that JSON readers keep exactly (2**53 - 1).
_MAX_SAFE_INTEGER = 9_007_199_254_740_991

# Counts of what was left out of, or changed in, the server's answer. Shown to the agent as
# "omitted", so that a shortened answer never looks complete:
#   fields           keys that are not on the allowlist
#   invalid_values   values of an unexpected type or format, shown as None
#   texts_shortened  texts cut to their maximum length (they end with "...")
#   texts_cleaned    texts from which control, bidi, zero-width or similar characters were removed
OmittedCounts = dict[str, int]

# Reads one untrusted value. Returns None when it is not usable.
FieldReader = Callable[[Any, OmittedCounts], Any]


@dataclass(frozen=True)
class ListField:
    """A bounded list. Left-out items are counted in a <name>_omitted field next to the list."""

    item: FieldReader
    max_items: int


# Allowlist of an object: every key that is not listed is left out and counted.
FieldSpec = dict[str, "FieldReader | ListField"]


def new_omitted_counts() -> OmittedCounts:
    """Create empty counts.

    Returns:
        The counts

    """
    return {"fields": 0, "invalid_values": 0, "texts_shortened": 0, "texts_cleaned": 0}


def clean_text(value: str, max_length: int, omitted: OmittedCounts | None = None) -> str | None:
    """Clean an untrusted text with sanitize_onchain_metadata and cut it to max_length.

    Args:
        value: The untrusted text
        max_length: Maximum length; a cut text ends with "..."
        omitted: Counts to update

    Returns:
        The cleaned text, or None when nothing readable is left

    """
    omitted = new_omitted_counts() if omitted is None else omitted
    cleaned = sanitize_onchain_metadata(value, len(value))
    if cleaned != value:
        omitted["texts_cleaned"] += 1
    if len(cleaned) > max_length:
        omitted["texts_shortened"] += 1
        return f"{cleaned[: max_length - 3]}..."
    return cleaned or None


def _checked(check: Callable[[Any], bool]) -> FieldReader:
    """Build a reader that accepts only values for which the check is true."""

    def read(raw: Any, omitted: OmittedCounts) -> Any:
        if check(raw):
            return raw
        omitted["invalid_values"] += 1
        return None

    return read


def _is_number(raw: Any) -> bool:
    """Check for a finite number (bool is not a number)."""
    if isinstance(raw, bool) or not isinstance(raw, int | float):
        return False
    try:
        return math.isfinite(raw)
    except OverflowError:
        return False


def matching(pattern: str) -> FieldReader:
    """Build a reader for strings in a fixed format (not cleaned: they match or are left out).

    Args:
        pattern: The pattern of the whole string

    Returns:
        The reader

    """
    compiled = re.compile(pattern)
    return _checked(lambda raw: isinstance(raw, str) and compiled.fullmatch(raw) is not None)


def text(max_length: int) -> FieldReader:
    """Build a reader for free text.

    Args:
        max_length: Maximum length

    Returns:
        The reader

    """

    def read(raw: Any, omitted: OmittedCounts) -> str | None:
        cleaned = clean_text(raw, max_length, omitted) if isinstance(raw, str) else None
        if cleaned is None:
            omitted["invalid_values"] += 1
        return cleaned

    return read


boolean = _checked(lambda raw: isinstance(raw, bool))
number = _checked(_is_number)
count = _checked(lambda raw: _is_number(raw) and 0 <= raw <= _MAX_SAFE_INTEGER and raw == int(raw))
address = matching(r"0x[0-9a-fA-F]{40}")
tx_hash = matching(r"0x[0-9a-fA-F]{64}")
time = matching(r"[0-9][0-9TZ:. +-]{0,39}")
identifier = matching(r"[A-Za-z0-9][A-Za-z0-9._/:-]{0,63}")


def read_list(raw: Any, field: ListField, omitted: OmittedCounts) -> tuple[list[Any], int]:
    """Read a list: unreadable items and items over the maximum are left out and counted.

    Args:
        raw: The untrusted value
        field: The list description
        omitted: Counts to update

    Returns:
        The items shown and the number left out (1 when the value is not a list at all)

    """
    if not isinstance(raw, list):
        omitted["invalid_values"] += 1
        return [], 1
    items: list[Any] = []
    for entry in raw:
        if len(items) == field.max_items:
            break
        item = field.item(entry, omitted)
        if item is not None:
            items.append(item)
    return items, len(raw) - len(items)


def fields(spec: FieldSpec) -> FieldReader:
    """Build a reader for an object.

    Only the listed keys are read, None stays None, and every other key is counted. Nesting is
    bounded by the description itself.

    Args:
        spec: The allowlist

    Returns:
        The reader

    """

    def read(raw: Any, omitted: OmittedCounts) -> dict[str, Any] | None:
        if not isinstance(raw, dict):
            omitted["invalid_values"] += 1
            return None
        out: dict[str, Any] = {}
        omitted["fields"] += sum(1 for key in raw if key not in spec)
        for key, field in spec.items():
            if key not in raw:
                continue
            if raw[key] is None:
                out[key] = None
            elif isinstance(field, ListField):
                out[key], left = read_list(raw[key], field, omitted)
                if left > 0:
                    out[f"{key}_omitted"] = left
            else:
                out[key] = field(raw[key], omitted)
        return out

    return read
