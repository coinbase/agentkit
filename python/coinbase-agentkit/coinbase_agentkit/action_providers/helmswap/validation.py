"""Validation and sanitization helpers for the HelmSwap action provider."""

import math
import re
from typing import Any
from urllib.parse import urlsplit

from web3 import Web3

from ..erc20.utils import sanitize_onchain_metadata

# Documented in x-fee-router at https://helmswap.com/openapi.json.
HELMSWAP_ROUTERS = {
    "1": "0xA93991fb66f3847Beab3B5e79B5da4F5c2184e52",
    "56": "0xA93991fb66f3847Beab3B5e79B5da4F5c2184e52",
    "999": "0x2384EFffE80523aAe945d996257810282D4E25eB",
    "4663": "0xA93991fb66f3847Beab3B5e79B5da4F5c2184e52",
    "5042": "0x917c533F38283898C6E6C0EEDA238AE6B7b90FD2",
    "8453": "0xB8da0dc565232632281738Bc0237409673D91487",
    "57073": "0xa6097c11a2A57bAEc02ebd180be567CA1cda288C",
    "99901": "0xa6097c11a2A57bAEc02ebd180be567CA1cda288C",
}
NATIVE_TOKEN = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
MAX_RESPONSE_BYTES = 512 * 1024


def safe_text(value: Any, max_length: int = 300) -> str:
    """Sanitize untrusted text, dropping non-string values."""
    if not isinstance(value, str):
        return ""
    value = value.replace("\u2028", "").replace("\u2029", "")
    return sanitize_onchain_metadata(value, max_length)


def validate_base_url(base_url: str) -> str:
    """Require an HTTPS base URL without credentials, query or fragment."""
    error = ValueError("HelmSwap base_url must be a valid https:// URL")
    try:
        parsed = urlsplit(base_url)
        _ = parsed.port
    except ValueError as err:
        raise error from err
    if (
        not base_url.startswith("https://")
        or parsed.scheme != "https"
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or "?" in base_url
        or "#" in base_url
        or "\\" in base_url
        or any(c.isspace() for c in base_url)
        or sanitize_onchain_metadata(base_url, max(len(base_url), 1)) != base_url
    ):
        raise error
    return base_url.rstrip("/")


def parse_amount(value: Any) -> int:
    """Parse an unsigned integer amount from the API."""
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,78}", value):
        return int(value)
    if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
        return value
    raise ValueError("HelmSwap returned an invalid token amount")


def safe_price_impact(impact: Any) -> int | float | str | None:
    """Return a numeric price impact, or None."""
    if not isinstance(impact, dict):
        return None
    value = impact.get("priceImpactPct")
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if abs(value) < 10**12 else None
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, str) and re.fullmatch(r"-?[0-9]{1,10}(\.[0-9]{1,10})?", value):
        return value
    return None


def _pick(source: dict[str, Any], fields: dict[str, str]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, kind in fields.items():
        if key not in source:
            continue
        value = source[key]
        if kind == "bool" and isinstance(value, bool):
            result[key] = value
        elif kind == "number":
            if (isinstance(value, int) and not isinstance(value, bool) and abs(value) < 10**12) or (
                isinstance(value, float) and math.isfinite(value)
            ):
                result[key] = value
        elif kind == "amount":
            if (isinstance(value, str) and re.fullmatch(r"[0-9]{1,78}", value)) or (
                isinstance(value, int) and not isinstance(value, bool) and 0 <= value < 2**256
            ):
                result[key] = value
        elif kind == "address":
            if value is None or (
                isinstance(value, str) and re.fullmatch(r"0x[a-fA-F0-9]{40}", value)
            ):
                result[key] = value
        elif kind == "description" and isinstance(value, str):
            result[key] = safe_text(value, 1000)
    return result


def safe_fee(fee: Any) -> dict[str, Any] | None:
    """Keep only known fee fields with validated, sanitized values."""
    if not isinstance(fee, dict):
        return None
    result = _pick(
        fee,
        {
            "disclosed": "bool",
            "feeBps": "number",
            "feeToken": "address",
            "swapAmountIn": "amount",
            "feeAmount": "amount",
            "netOutAmount": "amount",
            "grossOutAmount": "amount",
            "referrer": "address",
            "referrerShareBps": "number",
            "referrerAmount": "amount",
            "treasuryAmount": "amount",
            "description": "description",
        },
    )
    percent = fee.get("feePercent")
    if isinstance(percent, str) and re.fullmatch(r"[0-9]{1,3}(\.[0-9]{1,6})?%", percent):
        result["feePercent"] = safe_text(percent, 20)
    fee_from = fee.get("feeFrom")
    if isinstance(fee_from, str) and fee_from in ("input", "output"):
        result["feeFrom"] = fee_from
    if isinstance(fee.get("referrerSharePercent"), str):
        result["referrerSharePercent"] = safe_text(fee["referrerSharePercent"], 100)
    surplus = fee.get("surplusShare")
    if isinstance(surplus, dict):
        clean = _pick(
            surplus,
            {
                "disclosed": "bool",
                "enabled": "bool",
                "operatorShareBps": "number",
                "userShareBps": "number",
                "quotedOutNet": "amount",
                "description": "description",
            },
        )
        scope = surplus.get("scope")
        if isinstance(scope, str) and scope in (
            "evm-fee-router",
            "solana-unsupported",
            "keeper-fill-off",
            "not-via-fee-router",
            "fee-router-undeployed",
        ):
            clean["scope"] = scope
        result["surplusShare"] = clean
    return result


def safe_warnings(warnings: Any) -> list[str]:
    """Return a bounded list of sanitized warning strings."""
    if not isinstance(warnings, list):
        return []
    result = []
    for warning in warnings[:10]:
        text = safe_text(warning, 300)
        if text:
            result.append(text)
    return result


def _read_tx(tx: Any, chain_id: str) -> dict[str, Any]:
    if (
        not isinstance(tx, dict)
        or not isinstance(tx.get("to"), str)
        or not re.fullmatch(r"0x[a-fA-F0-9]{40}", tx["to"])
        or not isinstance(tx.get("data"), str)
        or not re.fullmatch(r"0x([0-9a-fA-F]{2})*", tx["data"])
    ):
        raise ValueError("HelmSwap returned an invalid transaction")
    if "chainId" in tx and tx["chainId"] is not None:
        tx_chain = tx["chainId"]
        if (
            isinstance(tx_chain, bool)
            or not isinstance(tx_chain, int | str)
            or str(tx_chain) != chain_id
        ):
            raise ValueError("HelmSwap returned a transaction for a different chain")
    raw_value = tx.get("value")
    value = 0
    if raw_value is not None:
        if (
            isinstance(raw_value, str)
            and len(raw_value) <= 80
            and re.fullmatch(r"0|[1-9][0-9]*|0x[0-9a-fA-F]+", raw_value)
        ):
            value = int(raw_value, 16) if raw_value.startswith("0x") else int(raw_value, 10)
        elif isinstance(raw_value, int) and not isinstance(raw_value, bool) and raw_value >= 0:
            value = raw_value
        else:
            raise ValueError("HelmSwap returned a transaction with an invalid value")
    return {"to": Web3.to_checksum_address(tx["to"]), "data": tx["data"], "value": value}


def validate_built_swap(
    built: Any, chain_id: str, sell_token: str, amount_in: str
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Validate every approval and the swap before signing any transaction."""
    if not isinstance(built, dict):
        raise ValueError("HelmSwap returned an invalid swap")
    amount = parse_amount(amount_in)
    if amount <= 0:
        raise ValueError("sell_amount must be greater than zero")
    known_router = HELMSWAP_ROUTERS.get(chain_id)
    if known_router is None:
        raise ValueError("HelmSwap has no known router for this chain")
    router = known_router.lower()
    native = sell_token.lower() == NATIVE_TOKEN

    swap = _read_tx(built.get("tx"), chain_id)
    if swap["to"].lower() != router:
        raise ValueError("HelmSwap swap transaction does not target the known HelmSwap router")
    if native:
        if swap["value"] > amount:
            raise ValueError("HelmSwap swap value exceeds the requested sell amount")
    elif swap["value"] != 0:
        raise ValueError("HelmSwap ERC-20 swap must not send native value")

    raw_approvals = built.get("approvals")
    if raw_approvals is None:
        raw_approvals = []
    if not isinstance(raw_approvals, list) or len(raw_approvals) > 2:
        raise ValueError("HelmSwap returned invalid approvals")
    if native and raw_approvals:
        raise ValueError("HelmSwap must not return approvals when selling the native asset")

    approvals = []
    for raw in raw_approvals:
        approval = _read_tx(raw, chain_id)
        if approval["to"].lower() != sell_token.lower():
            raise ValueError("HelmSwap approval does not target the requested sell token")
        if approval["value"] != 0:
            raise ValueError("HelmSwap approval must not send native value")
        data = approval["data"].lower()
        if not re.fullmatch(r"0x095ea7b3[0-9a-f]{128}", data):
            raise ValueError("HelmSwap approval is not a valid ERC-20 approve call")
        spender = data[10:74]
        approved = int(data[74:], 16)
        if spender != router[2:].rjust(64, "0") or approved not in (0, amount):
            raise ValueError(
                "HelmSwap approval must approve only the requested amount for the HelmSwap router"
            )
        approvals.append(approval)
    return approvals, swap
