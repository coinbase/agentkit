"""Utilities for Token Verdict action provider."""

import re
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import requests
from x402 import x402ClientSync
from x402.client_base import RequirementsView
from x402.http.clients.requests import wrapRequestsWithPayment
from x402.mechanisms.evm import EthAccountSigner
from x402.mechanisms.evm.exact.register import register_exact_evm_client

from ...wallet_providers.evm_wallet_provider import EvmWalletSigner
from .constants import (
    BASE_NETWORK,
    BASE_USDC_ADDRESS,
    TOKEN_VERDICT_BASE_URL,
    TOKEN_VERDICT_PATH,
    TOKEN_VERDICT_PAY_TO,
    TOKEN_VERDICT_PRICE,
    USDC_DECIMALS,
)
from .schemas import TokenVerdictSchema

USD_AMOUNT_PATTERN = re.compile(r"^\$?(\d+)(?:\.(\d+))?$")

# Atomic USDC units per dollar (10 ** USDC_DECIMALS), annotated so the
# exponentiation does not widen to Any under mypy strict.
ATOMIC_PER_DOLLAR: int = 10**USDC_DECIMALS

# Per-call HTTP timeout, in seconds, for the (paying) request.
REQUEST_TIMEOUT_SECONDS = 30

# Hard cap on the upstream response body we will parse and return.
MAX_RESPONSE_CHARS = 32_768

# Unicode categories stripped from untrusted strings before they can
# reach the agent's context: control, format (zero-width / bidi
# override), private-use, and surrogate characters.
UNSAFE_UNICODE_CATEGORIES = frozenset({"Cc", "Cf", "Co", "Cs"})

PaymentPolicy = Callable[[int, list[RequirementsView]], list[RequirementsView]]


@dataclass
class TokenVerdictOptions:
    """Options for the Token Verdict action provider.

    Attributes:
        base_url: Base URL of the Token Verdict service. Must use https://.
        max_amount_per_payment: Spend guard - the maximum USD amount the
            provider will sign for in a single call. Defaults to the
            service's known price, so a repriced or hostile endpoint can
            never silently charge the agent more.
        pay_to: Spend guard - the only recipient a payment may go to.
            Defaults to the service's production pay_to; a challenge
            naming any other recipient is refused before signing.
        session: Optional pre-configured requests session (test seam,
            mirroring the TypeScript provider's fetch override).

    """

    base_url: str = TOKEN_VERDICT_BASE_URL
    max_amount_per_payment: str = TOKEN_VERDICT_PRICE
    pay_to: str = TOKEN_VERDICT_PAY_TO
    session: requests.Session | None = None


def usd_to_atomic(amount: str) -> int:
    """Convert a USD amount string (e.g. "$0.02") to USDC atomic units.

    Args:
        amount: The USD amount string to convert.

    Returns:
        The amount in USDC atomic units (6 decimals).

    Raises:
        ValueError: If the amount string is not a valid USD amount.

    """
    match = USD_AMOUNT_PATTERN.match(amount.strip())
    if not match:
        raise ValueError(f"Invalid USD amount: {amount}")

    dollars: str = match.group(1)
    fraction: str = match.group(2) or ""
    if len(fraction) > USDC_DECIMALS:
        raise ValueError(f"USD amount has too many decimal places (max {USDC_DECIMALS}): {amount}")

    return int(dollars) * ATOMIC_PER_DOLLAR + int(fraction.ljust(USDC_DECIMALS, "0") or "0")


def max_amount_policy(
    max_amount_per_payment: str, expected_pay_to: str = TOKEN_VERDICT_PAY_TO
) -> PaymentPolicy:
    """Build the spend-guard payment policy.

    Mirrors the TypeScript provider's PaymentPolicy: a challenge's payment
    requirements are payable only if they ask for USDC on Base, to the
    service's expected pay_to, at or under the configured cap. Anything
    else is filtered out before signing, so the x402 client refuses
    instead of paying.

    Args:
        max_amount_per_payment: The maximum USD amount payable per call.
        expected_pay_to: The only recipient a payment may go to.

    Returns:
        A payment policy for the x402 client.

    """
    max_atomic = usd_to_atomic(max_amount_per_payment)

    def policy(version: int, options: list[RequirementsView]) -> list[RequirementsView]:
        del version
        return [
            option
            for option in options
            if str(option.network) == BASE_NETWORK
            and option.asset.lower() == BASE_USDC_ADDRESS.lower()
            and str(getattr(option, "pay_to", "")).lower() == expected_pay_to.lower()
            and int(option.get_amount()) <= max_atomic
        ]

    return policy


def create_paying_session(
    signer: EvmWalletSigner, options: TokenVerdictOptions
) -> requests.Session:
    """Create a requests session that pays x402 challenges automatically.

    Uses the same client stack AgentKit's own x402 action provider
    registers: the wallet provider's signer is bridged through
    EthAccountSigner into the x402 SDK's exact EVM scheme.

    Args:
        signer: The EVM signer from the agent's wallet provider.
        options: The provider options (spend guard, optional session).

    Returns:
        A requests session with the x402 payment adapter mounted.

    """
    client = x402ClientSync()
    # EthAccountSigner is annotated for eth_account's LocalAccount, but it
    # only relies on the BaseAccount surface (address + sign_typed_data)
    # that EvmWalletSigner implements - the same call the repo's x402
    # action provider makes in _create_x402_client.
    register_exact_evm_client(
        client,
        EthAccountSigner(signer),  # type: ignore[arg-type]
        policies=[max_amount_policy(options.max_amount_per_payment, options.pay_to)],
    )
    session = options.session or requests.Session()
    return wrapRequestsWithPayment(session, client)


def _normalize_base_url(base_url: str) -> str:
    """Validate and normalize the service base URL.

    Only https:// URLs are accepted: the request carries a signed
    payment authorization, so a plaintext or downgraded endpoint is
    never used.

    Args:
        base_url: The configured base URL.

    Returns:
        The base URL with any trailing slashes stripped.

    Raises:
        ValueError: If the base URL does not use https://.

    """
    if not base_url.startswith("https://"):
        raise ValueError(f"Token Verdict base URL must use https://: {base_url}")
    return base_url.rstrip("/")


def _sanitize_text(value: Any, max_length: int) -> str | None:
    """Strip unsafe Unicode from an untrusted string and cap its length.

    Args:
        value: The untrusted value (only strings are kept).
        max_length: The maximum length of the sanitized string.

    Returns:
        The sanitized string, or None if the value was not a string.

    """
    if not isinstance(value, str):
        return None
    cleaned = "".join(
        char for char in value if unicodedata.category(char) not in UNSAFE_UNICODE_CATEGORIES
    )
    return cleaned.strip()[:max_length]


def _as_number(value: Any) -> int | float | None:
    """Return a value only if it is a real JSON number."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return value
    return None


def _sanitize_verdict(verdict: dict[str, Any]) -> dict[str, Any]:
    """Narrow an untrusted upstream verdict to the declared fields.

    Unknown fields are dropped, arrays and strings are capped, and
    every free-text string is sanitized before it can reach the
    agent's context.

    Args:
        verdict: The raw parsed upstream JSON.

    Returns:
        The allowlisted, sanitized verdict.

    """
    clean: dict[str, Any] = {}

    token = verdict.get("token")
    if isinstance(token, dict):
        clean_token: dict[str, Any] = {}
        for key, max_length in (("address", 64), ("symbol", 50), ("name", 100), ("chain", 32)):
            text = _sanitize_text(token.get(key), max_length)
            if text is not None:
                clean_token[key] = text
        clean["token"] = clean_token

    verdict_label = _sanitize_text(verdict.get("verdict"), 32)
    if verdict_label is not None:
        clean["verdict"] = verdict_label
    score = _as_number(verdict.get("score"))
    if score is not None:
        clean["score"] = score

    signals = verdict.get("signals")
    if isinstance(signals, list):
        clean_signals: list[dict[str, Any]] = []
        for signal in signals[:12]:
            clean_signal: dict[str, Any] = {}
            if isinstance(signal, dict):
                name = _sanitize_text(signal.get("name"), 100)
                detail = _sanitize_text(signal.get("detail"), 500)
                signal_score = _as_number(signal.get("score"))
                weight = _as_number(signal.get("weight"))
                if name is not None:
                    clean_signal["name"] = name
                if signal_score is not None:
                    clean_signal["score"] = signal_score
                if weight is not None:
                    clean_signal["weight"] = weight
                if detail is not None:
                    clean_signal["detail"] = detail
            clean_signals.append(clean_signal)
        clean["signals"] = clean_signals

    take = _sanitize_text(verdict.get("take"), 2_000)
    if take is not None:
        clean["take"] = take

    market = verdict.get("market")
    if isinstance(market, dict):
        clean_market: dict[str, Any] = {}
        price_usd = market.get("price_usd")
        if isinstance(price_usd, str):
            clean_market["price_usd"] = _sanitize_text(price_usd, 64)
        elif _as_number(price_usd) is not None:
            clean_market["price_usd"] = price_usd
        for key in ("liquidity_usd", "volume_24h_usd", "price_change_24h_pct"):
            number = _as_number(market.get(key))
            if number is not None:
                clean_market[key] = number
        txns = market.get("txns_24h")
        if isinstance(txns, dict):
            clean_txns: dict[str, Any] = {}
            for key in ("buys", "sells"):
                number = _as_number(txns.get(key))
                if number is not None:
                    clean_txns[key] = number
            clean_market["txns_24h"] = clean_txns
        dex = _sanitize_text(market.get("dex"), 50)
        if dex is not None:
            clean_market["dex"] = dex
        pair_url = _sanitize_text(market.get("pair_url"), 300)
        if pair_url is not None:
            clean_market["pair_url"] = pair_url
        clean["market"] = clean_market

    return clean


def fetch_token_verdict(
    signer: EvmWalletSigner, args: TokenVerdictSchema, options: TokenVerdictOptions
) -> dict[str, Any]:
    """Call Token Verdict, paying its x402 challenge from the agent wallet.

    Args:
        signer: The EVM signer from the agent's wallet provider.
        args: The validated action arguments.
        options: The provider options.

    Returns:
        The service's verdict response, allowlisted and sanitized.

    Raises:
        RuntimeError: If the service responds with a non-200 status.
        ValueError: If the configured base URL does not use https://.

    """
    base_url = _normalize_base_url(options.base_url)
    session = create_paying_session(signer, options)
    response = session.post(
        f"{base_url}{TOKEN_VERDICT_PATH}",
        json={"address": args.address, "chain": args.chain},
        timeout=REQUEST_TIMEOUT_SECONDS,
        allow_redirects=False,
    )
    if len(response.text) > MAX_RESPONSE_CHARS:
        raise RuntimeError(
            f"Token Verdict response exceeded the {MAX_RESPONSE_CHARS}-character safety cap"
        )
    if response.status_code != 200:
        body = _sanitize_text(response.text, 200) or ""
        raise RuntimeError(f"Token Verdict request failed: HTTP {response.status_code}: {body}")

    data = response.json()
    if not isinstance(data, dict):
        raise RuntimeError("Token Verdict request failed: response was not a JSON object")
    return _sanitize_verdict(data)
