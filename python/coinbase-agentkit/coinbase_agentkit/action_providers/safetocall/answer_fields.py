"""Allowlist of the SafeToCall action output.

Every key of the API answer that is not named here is left out and counted. Keep in step with
answerFields.ts of the TypeScript provider.
"""

from __future__ import annotations

from typing import Any

from .constants import MAX_LIST_ITEMS, MAX_OPERATIONS, MAX_REASON_LENGTH, MAX_TEXT_LENGTH
from .sanitize import (
    FieldReader,
    FieldSpec,
    ListField,
    OmittedCounts,
    address,
    boolean,
    count,
    fields,
    identifier,
    matching,
    number,
    text,
    time,
    tx_hash,
)

_label = text(100)
_note = text(MAX_TEXT_LENGTH)


def _controller(depth: int) -> FieldReader:
    """Describe who holds a control right (owner, proxy admin, ...), followed for a few levels."""
    spec: FieldSpec = {
        "address": address,
        "kind": _label,
        "note": _note,
        "threshold": count,
        "owners_count": count,
        "delay_seconds": count,
        "min_delay_seconds": count,
        "via": ListField(address, 10),
    }
    if depth > 0:
        spec["owner"] = _controller(depth - 1)
        spec["admin"] = _controller(depth - 1)
    return fields(spec)


_code_event = fields(
    {
        "event": _label,
        "kind": _label,
        "block": count,
        "time": time,
        "tx": tx_hash,
        "new_implementation": address,
        "creator": address,
        "factory": address,
        "reason": _note,
    }
)

_source_code = fields({"verified": boolean, "name": _label})

_queued_call = fields(
    {
        "timelock": address,
        "timelock_kind": _label,
        "operation_id": matching(r"(?:0x[0-9a-fA-F]{1,64}|[0-9]{1,78})"),
        "call": text(150),
        "target": address,
        "change_class": _label,
        "changes_this_contract": boolean,
        "eta": time,
        "eta_in_hours": number,
        "eta_passed": boolean,
        "live_status": _label,
        "status_at_radar_run": _label,
        "scheduled_tx": tx_hash,
        "scheduled_time": time,
    }
)

_simulated_trade = fields(
    {
        "ok": boolean,
        "sell_tax_pct": number,
        "transfer_tax_pct": number,
        "round_trip_loss_pct": number,
        "reason": _note,
    }
)

_determined = fields({"determined": boolean, "reason": _note})

_function_names = ListField(text(80), 10)

_token = fields(
    {
        "is_erc20": boolean,
        "symbol": text(50),
        "name": text(50),
        "decimals": count,
        "owner": address,
        "ownership_renounced": boolean,
        "owner_powers": fields(
            {
                "found": fields(
                    {
                        "mint": _function_names,
                        "blacklist": _function_names,
                        "pause": _function_names,
                        "drain": _function_names,
                        "fee": _function_names,
                        "limits": _function_names,
                        "trading": _function_names,
                        "external_hook": _function_names,
                        "upgrade": _function_names,
                    }
                ),
                "note": _note,
            }
        ),
        "token_age_hours": number,
        "checks_passed": boolean,
        "checks_not_passed": ListField(_note, MAX_LIST_ITEMS),
        "liquidity_unlocked_large_pool": boolean,
        "lp": _determined,
        "lp_owner": _determined,
        "simulation": fields(
            {
                "ran": boolean,
                "reason": _note,
                "buy_ok": boolean,
                "buy_tax_pct": number,
                "sell_next_block": _simulated_trade,
                "sell_after_1h": _simulated_trade,
                "sell_after_7d": _simulated_trade,
                "sell_other_coinbase_gasprice": _simulated_trade,
                "transfer_to_fresh_wallet": _simulated_trade,
            }
        ),
    }
)

_unknown_object = fields({"field": _label, "reason": _note})


def _unknown_entry(raw: Any, omitted: OmittedCounts) -> dict[str, Any] | None:
    """Read one entry of unknowns: {field, reason}, or only a text.

    An entry without any readable text is left out (and counted by the list).
    """
    if isinstance(raw, str):
        entry = {"field": None, "reason": _note(raw, omitted)}
    else:
        entry = _unknown_object(raw, omitted)
    return entry if entry and (entry.get("field") or entry.get("reason")) else None


REASON_FIELD = text(MAX_REASON_LENGTH)
NOT_CHECKED_FIELD = ListField(_note, MAX_LIST_ITEMS)

# All answer fields except verdict, complete and evidence, which format_answer handles itself.
ANSWER_FIELDS: FieldSpec = {
    "reason": REASON_FIELD,
    "caution_kind": _label,
    "not_checked": NOT_CHECKED_FIELD,
    "unknowns": ListField(_unknown_entry, MAX_LIST_ITEMS),
    "verdict_signals": ListField(_note, MAX_LIST_ITEMS),
    "flags": fields(
        {
            "is_contract": boolean,
            "unverified_source": boolean,
            "upgraded_last_7d": boolean,
            "admin_is_eoa": boolean,
            "change_pending_48h": boolean,
            "change_pending_any": boolean,
            "watched_read_changed_last_7d": boolean,
        }
    ),
    "pending_changes": fields(
        {
            "radar_covers_chain": boolean,
            "coverage_note": text(500),
            "queue_scan_covers_this_contract": boolean,
            "operations": ListField(_queued_call, MAX_OPERATIONS),
            "other_queued_calls_to_this_address": ListField(_queued_call, MAX_OPERATIONS),
        }
    ),
    "token": _token,
    "checked_at_block": count,
    "generated_at": time,
    "cache": fields({"hit": boolean, "age_seconds": number, "chain_data_as_of": time}),
    "account": fields({"type": _label, "code_size_bytes": count, "code_hash": tx_hash}),
    "proxy": fields(
        {
            "is_proxy": boolean,
            "pattern": _label,
            "implementation": address,
            "beacon": address,
            "admin_slot_value": address,
        }
    ),
    "control": fields(
        {
            "owner": _controller(2),
            "owner_reason": _note,
            "proxy_admin": _controller(2),
            "upgrade_authority_note": _note,
            "authority_leaves": ListField(_controller(0), 20),
        }
    ),
    "code_history": fields(
        {
            "last_upgrade_event": _code_event,
            "creation": _code_event,
            "last_code_change": _code_event,
            "event_coverage": fields({"full_history": boolean}),
            "code_age_days": number,
            "code_newer_than_window": boolean,
            "code_changed_last_24h": boolean,
            "upgraded_last_7d": boolean,
        }
    ),
    "source_verification": fields({"address": _source_code, "implementation": _source_code}),
    "untrusted_text_flags": ListField(fields({"field": _label, "kind": _label}), 10),
    "schema": identifier,
    "method_version": identifier,
    "billing": fields({"tier": identifier}),
    "signature": fields(
        {
            "scheme": _label,
            "signer": address,
            "message": text(1000),
            "signature": matching(r"0x[0-9a-fA-F]{130}"),
            "verify": text(200),
        }
    ),
}
