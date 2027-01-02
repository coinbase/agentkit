"""Native zero-dependency pre-sign spend policy and reservation-safe ledger for x402."""

from __future__ import annotations

import re
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlparse

DEFAULT_WINDOW_MS = 3_600_000
DEFAULT_MAX_CONSECUTIVE_FAILURES = 3
DEFAULT_COOLDOWN_MS = 300_000
_EVM_ADDRESS_RE = re.compile(r"^0x[0-9a-fA-F]{40}$")
_DIGITS_RE = re.compile(r"^[0-9]+$")


@dataclass
class X402SpendPolicy:
    """Deterministic pre-sign spend policy evaluated against live x402 payment challenges."""

    allowed_pay_to: Sequence[str] | None = None
    pinned_pay_to_by_origin: Mapping[str, str | Sequence[str]] | None = None
    allowed_schemes: Sequence[str] | None = None
    allowed_networks: Sequence[str] | None = None
    allowed_assets: Sequence[str] | None = None
    max_per_call_atomic: int | str | None = None
    max_per_origin_window_atomic: int | str | None = None
    window_ms: int = DEFAULT_WINDOW_MS
    max_session_atomic: int | str | None = None
    allow_loopback_http: bool = True
    allow_insecure_http: bool = False
    max_consecutive_failures: int = DEFAULT_MAX_CONSECUTIVE_FAILURES
    cooldown_ms: int = DEFAULT_COOLDOWN_MS


def _now_ms() -> int:
    """Return current epoch time in milliseconds."""
    return int(time.time() * 1000)


def _normalize_address(address: str) -> str:
    """Normalize an address (case-insensitive for EVM 0x addresses, exact otherwise)."""
    trimmed = address.strip()
    return trimmed.lower() if _EVM_ADDRESS_RE.match(trimmed) else trimmed


def _addresses_match(left: str, right: str) -> bool:
    """Compare two recipient or asset addresses with chain-appropriate case sensitivity."""
    return _normalize_address(left) == _normalize_address(right)


def _parse_non_negative_atomic(value: Any) -> int | None:
    """Parse a non-negative integer atomic amount from int or decimal string."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value >= 0 else None
    if isinstance(value, str):
        trimmed = value.strip()
        if _DIGITS_RE.match(trimmed):
            return int(trimmed)
    return None


def _normalize_origin(value: str) -> str | None:
    """Normalize a URL or origin string to lowercase scheme://netloc."""
    parsed = urlparse(value.strip())
    if not parsed.scheme or not parsed.netloc:
        return None
    return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"


def _is_loopback_host(hostname: str | None) -> bool:
    """Return True if hostname refers to a local loopback interface."""
    if not hostname:
        return False
    return hostname.lower() in {"localhost", "127.0.0.1", "::1"}


def _policy_get(
    policy: X402SpendPolicy | Mapping[str, Any], snake_key: str, camel_key: str, default: Any = None
) -> Any:
    """Read a policy field from either an X402SpendPolicy dataclass or snake/camel dict."""
    if isinstance(policy, X402SpendPolicy):
        return getattr(policy, snake_key)
    if snake_key in policy:
        return policy[snake_key]
    if camel_key in policy:
        return policy[camel_key]
    return default


class MemoryX402SpendLedger:
    """In-memory reservation-safe spend ledger and per-origin circuit breaker."""

    def __init__(self) -> None:
        """Initialize empty session and per-origin spend accounting."""
        self._committed_session_atomic = 0
        self._reserved_session_atomic = 0
        self._next_reservation_seq = 1
        self._reservations: dict[str, dict[str, Any]] = {}
        self._origins: dict[str, dict[str, Any]] = {}

    def _get_or_create_origin(self, origin: str) -> dict[str, Any]:
        """Return mutable per-origin ledger state, creating it if absent."""
        key = origin.lower()
        state = self._origins.get(key)
        if state is None:
            state = {
                "committedAtomic": 0,
                "entries": [],
                "consecutiveFailures": 0,
                "cooldownUntilMs": None,
                "lastFailureReason": None,
            }
            self._origins[key] = state
        return state

    def is_origin_in_cooldown(self, origin: str, now_ms: int | None = None) -> dict[str, Any]:
        """Check whether an origin is currently in failure cooldown.

        Args:
            origin: Normalized lowercase service origin.
            now_ms: Optional timestamp override in milliseconds.

        Returns:
            Dictionary with ``inCooldown``, ``retryAfterMs``, and ``lastFailureReason``.

        """
        current_ms = _now_ms() if now_ms is None else now_ms
        state = self._origins.get(origin.lower())
        if state is None or state["cooldownUntilMs"] is None:
            return {
                "inCooldown": False,
                "retryAfterMs": 0,
                "lastFailureReason": state["lastFailureReason"] if state else None,
            }
        remaining = int(state["cooldownUntilMs"]) - current_ms
        if remaining <= 0:
            state["cooldownUntilMs"] = None
            return {
                "inCooldown": False,
                "retryAfterMs": 0,
                "lastFailureReason": state["lastFailureReason"],
            }
        return {
            "inCooldown": True,
            "retryAfterMs": remaining,
            "lastFailureReason": state["lastFailureReason"],
        }

    def get_origin_window_spend(
        self, origin: str, window_ms: int, now_ms: int | None = None
    ) -> int:
        """Return committed plus active reserved spend for an origin within a rolling window.

        Args:
            origin: Normalized lowercase service origin.
            window_ms: Rolling window duration in milliseconds.
            now_ms: Optional timestamp override in milliseconds.

        Returns:
            Total atomic spend in the active window.

        """
        current_ms = _now_ms() if now_ms is None else now_ms
        key = origin.lower()
        cutoff = current_ms - max(0, int(window_ms))
        total = 0

        state = self._origins.get(key)
        if state is not None:
            for entry in state["entries"]:
                if entry["timestampMs"] >= cutoff:
                    total += int(entry["amountAtomic"])

        for reservation in self._reservations.values():
            if reservation["origin"] == key:
                total += int(reservation["amountAtomic"])

        return total

    def get_session_spend(self) -> int:
        """Return total committed plus active reserved spend across the session."""
        return self._committed_session_atomic + self._reserved_session_atomic

    def reserve(self, origin: str, amount_atomic: int, now_ms: int | None = None) -> str:
        """Reserve budget before signing and return a unique reservation identifier.

        Args:
            origin: Normalized lowercase service origin.
            amount_atomic: Non-negative atomic amount to reserve.
            now_ms: Optional timestamp override in milliseconds.

        Returns:
            Unique reservation ID string.

        """
        if amount_atomic < 0:
            raise ValueError("Reservation amount must be non-negative")
        key = origin.lower()
        current_ms = _now_ms() if now_ms is None else now_ms
        reservation_id = f"x402-res-{self._next_reservation_seq}"
        self._next_reservation_seq += 1
        self._reservations[reservation_id] = {
            "origin": key,
            "amountAtomic": int(amount_atomic),
            "createdAtMs": current_ms,
        }
        self._reserved_session_atomic += int(amount_atomic)
        self._get_or_create_origin(key)
        return reservation_id

    def commit(self, reservation_id: str, now_ms: int | None = None) -> bool:
        """Commit an active reservation after successful delivery and reset origin failures.

        Args:
            reservation_id: Reservation ID returned by :meth:`reserve`.
            now_ms: Optional timestamp override in milliseconds.

        Returns:
            True if the reservation was active and committed.

        """
        reservation = self._reservations.pop(reservation_id, None)
        if reservation is None:
            return False
        current_ms = _now_ms() if now_ms is None else now_ms
        amount = int(reservation["amountAtomic"])
        self._reserved_session_atomic -= amount
        self._committed_session_atomic += amount

        state = self._get_or_create_origin(reservation["origin"])
        state["committedAtomic"] += amount
        state["entries"].append({"amountAtomic": amount, "timestampMs": current_ms})
        state["consecutiveFailures"] = 0
        state["cooldownUntilMs"] = None
        state["lastFailureReason"] = None
        return True

    def release(
        self,
        reservation_id: str,
        *,
        record_failure: bool = False,
        failure_reason: str | None = None,
        retain_outlay_in_budget: bool = False,
        max_consecutive_failures: int = DEFAULT_MAX_CONSECUTIVE_FAILURES,
        cooldown_ms: int = DEFAULT_COOLDOWN_MS,
        now_ms: int | None = None,
    ) -> bool:
        """Release an active reservation on error or abort.

        Args:
            reservation_id: Reservation ID returned by :meth:`reserve`.
            record_failure: Whether to increment consecutive failure count for the origin.
            failure_reason: Optional diagnostic reason string.
            retain_outlay_in_budget: If True, keep the outlay counted toward committed spend.
            max_consecutive_failures: Consecutive failures required to open cooldown.
            cooldown_ms: Cooldown duration in milliseconds.
            now_ms: Optional timestamp override in milliseconds.

        Returns:
            True if the reservation was active and released.

        """
        reservation = self._reservations.pop(reservation_id, None)
        if reservation is None:
            return False
        current_ms = _now_ms() if now_ms is None else now_ms
        amount = int(reservation["amountAtomic"])
        self._reserved_session_atomic -= amount

        state = self._get_or_create_origin(reservation["origin"])
        if retain_outlay_in_budget:
            self._committed_session_atomic += amount
            state["committedAtomic"] += amount
            state["entries"].append({"amountAtomic": amount, "timestampMs": current_ms})

        if record_failure:
            state["consecutiveFailures"] += 1
            state["lastFailureReason"] = failure_reason or "delivery_failure"
            if (
                max_consecutive_failures > 0
                and cooldown_ms > 0
                and state["consecutiveFailures"] >= max_consecutive_failures
            ):
                state["cooldownUntilMs"] = current_ms + cooldown_ms

        return True

    def snapshot(self) -> dict[str, Any]:
        """Return a point-in-time snapshot of session and per-origin spend accounting."""
        return {
            "committedSessionAtomic": self._committed_session_atomic,
            "reservedSessionAtomic": self._reserved_session_atomic,
            "activeReservations": len(self._reservations),
            "origins": {
                origin: {
                    "committedAtomic": state["committedAtomic"],
                    "consecutiveFailures": state["consecutiveFailures"],
                    "cooldownUntilMs": state["cooldownUntilMs"],
                    "lastFailureReason": state["lastFailureReason"],
                }
                for origin, state in self._origins.items()
            },
        }


def evaluate_x402_pre_sign_policy(
    url: str,
    challenge: Mapping[str, Any],
    policy: X402SpendPolicy | Mapping[str, Any],
    ledger: MemoryX402SpendLedger | None = None,
    *,
    now_ms: int | None = None,
) -> dict[str, Any]:
    """Evaluate a live x402 payment challenge against a spend policy before signing.

    Args:
        url: Target request URL.
        challenge: Live 402 payment requirement mapping.
        policy: :class:`X402SpendPolicy` instance or policy mapping.
        ledger: Optional :class:`MemoryX402SpendLedger` for caps and circuit breaking.
        now_ms: Optional timestamp override in milliseconds.

    Returns:
        Decision dictionary with ``allow=True`` and ``reservationId``, or ``allow=False``
        with ``code`` and ``reason``.

    """
    current_ms = _now_ms() if now_ms is None else now_ms
    parsed = urlparse(url.strip())
    if not parsed.scheme or not parsed.netloc:
        return {
            "allow": False,
            "code": "invalid_url",
            "reason": f'Invalid request URL "{url}".',
            "origin": None,
            "challenge": None,
        }

    scheme_url = parsed.scheme.lower()
    origin = f"{scheme_url}://{parsed.netloc.lower()}"
    allow_loopback = bool(_policy_get(policy, "allow_loopback_http", "allowLoopbackHttp", True))
    allow_insecure = bool(_policy_get(policy, "allow_insecure_http", "allowInsecureHttp", False))

    if scheme_url != "https" and not (
        scheme_url == "http"
        and (allow_insecure or (allow_loopback and _is_loopback_host(parsed.hostname)))
    ):
        return {
            "allow": False,
            "code": "insecure_transport",
            "reason": f'Refusing x402 payment over insecure transport "{scheme_url}:" for origin "{origin}".',
            "origin": origin,
            "challenge": None,
        }

    pay_scheme = str(challenge.get("scheme") or "").strip()
    network = str(challenge.get("network") or "").strip()
    asset = str(challenge.get("asset") or "").strip()
    pay_to = str(challenge.get("payTo") or challenge.get("pay_to") or "").strip()
    amount_raw = (
        challenge.get("maxAmountRequired")
        if challenge.get("maxAmountRequired") is not None
        else (
            challenge.get("max_amount_required")
            if challenge.get("max_amount_required") is not None
            else challenge.get("amount")
        )
    )
    amount_atomic = _parse_non_negative_atomic(amount_raw)

    if not pay_scheme or not network or not asset or not pay_to or amount_atomic is None:
        return {
            "allow": False,
            "code": "invalid_challenge",
            "reason": "Live 402 payment requirement is missing required scheme, network, asset, payTo, or atomic amount.",
            "origin": origin,
            "challenge": None,
        }

    normalized_challenge = {
        "scheme": pay_scheme,
        "network": network,
        "asset": asset,
        "payTo": pay_to,
        "amountAtomic": amount_atomic,
    }

    allowed_schemes = _policy_get(policy, "allowed_schemes", "allowedSchemes")
    if allowed_schemes:
        normalized_schemes = [str(s).strip().lower() for s in allowed_schemes]
        if pay_scheme.lower() not in normalized_schemes:
            return {
                "allow": False,
                "code": "disallowed_scheme",
                "reason": f'Scheme "{pay_scheme}" is not in allowedSchemes ({", ".join(allowed_schemes)}).',
                "origin": origin,
                "challenge": normalized_challenge,
            }

    allowed_networks = _policy_get(policy, "allowed_networks", "allowedNetworks")
    if allowed_networks:
        normalized_networks = [str(n).strip().lower() for n in allowed_networks]
        if network.lower() not in normalized_networks:
            return {
                "allow": False,
                "code": "disallowed_network",
                "reason": f'Network "{network}" is not in allowedNetworks ({", ".join(allowed_networks)}).',
                "origin": origin,
                "challenge": normalized_challenge,
            }

    allowed_assets = _policy_get(policy, "allowed_assets", "allowedAssets")
    if allowed_assets and not any(_addresses_match(str(a), asset) for a in allowed_assets):
        return {
            "allow": False,
            "code": "disallowed_asset",
            "reason": f'Asset "{asset}" is not in allowedAssets.',
            "origin": origin,
            "challenge": normalized_challenge,
        }

    allowed_pay_to = _policy_get(policy, "allowed_pay_to", "allowedPayTo")
    if allowed_pay_to and not any(_addresses_match(str(a), pay_to) for a in allowed_pay_to):
        return {
            "allow": False,
            "code": "untrusted_pay_to",
            "reason": f'Recipient payTo "{pay_to}" is not in allowedPayTo.',
            "origin": origin,
            "challenge": normalized_challenge,
        }

    pinned_by_origin = _policy_get(policy, "pinned_pay_to_by_origin", "pinnedPayToByOrigin")
    if pinned_by_origin:
        for configured_origin, pinned_val in pinned_by_origin.items():
            normalized_cfg = (
                _normalize_origin(str(configured_origin)) or str(configured_origin).strip().lower()
            )
            if normalized_cfg == origin:
                pinned_list = [pinned_val] if isinstance(pinned_val, str) else list(pinned_val)
                if not any(_addresses_match(str(addr), pay_to) for addr in pinned_list):
                    return {
                        "allow": False,
                        "code": "pinned_pay_to_mismatch",
                        "reason": f'Recipient payTo "{pay_to}" does not match pinned recipient for origin "{origin}".',
                        "origin": origin,
                        "challenge": normalized_challenge,
                    }
                break

    max_per_call_raw = _policy_get(policy, "max_per_call_atomic", "maxPerCallAtomic")
    if max_per_call_raw is not None:
        max_per_call = _parse_non_negative_atomic(max_per_call_raw)
        if max_per_call is None:
            return {
                "allow": False,
                "code": "invalid_policy",
                "reason": "spend_policy max_per_call_atomic must be a non-negative integer.",
                "origin": origin,
                "challenge": normalized_challenge,
            }
        if amount_atomic > max_per_call:
            return {
                "allow": False,
                "code": "max_per_call_exceeded",
                "reason": f"Payment amount ({amount_atomic}) exceeds maxPerCallAtomic ({max_per_call}).",
                "origin": origin,
                "challenge": normalized_challenge,
            }

    if ledger is not None:
        cooldown = ledger.is_origin_in_cooldown(origin, now_ms=current_ms)
        if cooldown["inCooldown"]:
            return {
                "allow": False,
                "code": "origin_circuit_open",
                "reason": (
                    f'Origin "{origin}" is in failure cooldown for {cooldown["retryAfterMs"]}ms '
                    f'({cooldown["lastFailureReason"] or "recent_failures"}).'
                ),
                "origin": origin,
                "challenge": normalized_challenge,
            }

        max_window_raw = _policy_get(
            policy, "max_per_origin_window_atomic", "maxPerOriginWindowAtomic"
        )
        if max_window_raw is not None:
            max_window = _parse_non_negative_atomic(max_window_raw)
            if max_window is None:
                return {
                    "allow": False,
                    "code": "invalid_policy",
                    "reason": "spend_policy max_per_origin_window_atomic must be a non-negative integer.",
                    "origin": origin,
                    "challenge": normalized_challenge,
                }
            window_ms = int(_policy_get(policy, "window_ms", "windowMs", DEFAULT_WINDOW_MS))
            used_window = ledger.get_origin_window_spend(origin, window_ms, now_ms=current_ms)
            if used_window + amount_atomic > max_window:
                return {
                    "allow": False,
                    "code": "origin_window_cap_exceeded",
                    "reason": (
                        f'Origin "{origin}" window spend ({used_window + amount_atomic}) '
                        f"exceeds maxPerOriginWindowAtomic ({max_window})."
                    ),
                    "origin": origin,
                    "challenge": normalized_challenge,
                }

        max_session_raw = _policy_get(policy, "max_session_atomic", "maxSessionAtomic")
        if max_session_raw is not None:
            max_session = _parse_non_negative_atomic(max_session_raw)
            if max_session is None:
                return {
                    "allow": False,
                    "code": "invalid_policy",
                    "reason": "spend_policy max_session_atomic must be a non-negative integer.",
                    "origin": origin,
                    "challenge": normalized_challenge,
                }
            used_session = ledger.get_session_spend()
            if used_session + amount_atomic > max_session:
                return {
                    "allow": False,
                    "code": "session_cap_exceeded",
                    "reason": (
                        f"Session spend ({used_session + amount_atomic}) "
                        f"exceeds maxSessionAtomic ({max_session})."
                    ),
                    "origin": origin,
                    "challenge": normalized_challenge,
                }

        reservation_id = ledger.reserve(origin, amount_atomic, now_ms=current_ms)
        return {
            "allow": True,
            "reservationId": reservation_id,
            "origin": origin,
            "challenge": normalized_challenge,
        }

    return {
        "allow": True,
        "reservationId": None,
        "origin": origin,
        "challenge": normalized_challenge,
    }
