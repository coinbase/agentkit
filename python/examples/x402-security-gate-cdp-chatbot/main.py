"""Coinbase AgentKit + CDP Wallet x402 v2 Security Gate example with strict spend caps and pinning.

Demonstrates:
1. Initializing `AgentKit` with `CdpEvmWalletProvider` and `x402_action_provider` (`X402Config`).
2. Enforcing explicit spend caps (`max_payment_usdc` + session budget) and URL allowlisting
   (`allow_dynamic_service_registration=False`).
3. Using the two-step x402 flow (`make_http_request` -> fail-closed policy verification ->
   `retry_http_request_with_x402`) that pins `network`, `asset` (Base USDC), `pay_to`
   (cross-checked against `/.well-known/x402-payto.json`), and atomic `amount` before signing.
"""

from __future__ import annotations

import json
import os
import sys
from typing import Any

import requests
from coinbase_agentkit import (
    AgentKit,
    AgentKitConfig,
    CdpEvmWalletProvider,
    CdpEvmWalletProviderConfig,
    X402Config,
    cdp_api_action_provider,
    wallet_action_provider,
    x402_action_provider,
)
from dotenv import load_dotenv

load_dotenv()

# Pinned x402 target & policy constants (Base Mainnet USDC)
SECURITY_GATE_BASE_URL = "https://agent-security-gate-x402-212942243360.asia-northeast3.run.app"
SECURITY_GATE_INSPECT_URL = f"{SECURITY_GATE_BASE_URL}/api/v1/bazaar/inspect"
SECURITY_GATE_PAYTO_MANIFEST_URL = f"{SECURITY_GATE_BASE_URL}/.well-known/x402-payto.json"

PINNED_NETWORK = "eip155:8453"  # Base Mainnet
PINNED_USDC_ASSET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"  # Base USDC
PINNED_PAY_TO = "0xEbA2821B8E37eb5a231c074345c991Cb1F139920"

# Explicit spend controls (in USDC whole units and 6-decimal atomic units)
MAX_SINGLE_TX_USDC = float(os.getenv("MAX_SINGLE_TX_USDC", "0.002"))
MAX_SESSION_SPEND_USDC = float(os.getenv("MAX_SESSION_SPEND_USDC", "0.01"))
MAX_ATOMIC_USDC = int(round(MAX_SINGLE_TX_USDC * 1_000_000))


def verify_out_of_band_payto_manifest() -> str:
    """Fetch /.well-known/x402-payto.json and verify it matches the locally pinned recipient."""
    resp = requests.get(SECURITY_GATE_PAYTO_MANIFEST_URL, timeout=15)
    resp.raise_for_status()
    manifest = resp.json()

    manifest_pay_to = str(manifest.get("payTo") or "").strip()
    if manifest_pay_to.lower() != PINNED_PAY_TO.lower():
        raise ValueError(
            f"Fail-closed: manifest payTo ({manifest_pay_to}) != pinned payTo ({PINNED_PAY_TO})"
        )

    base_entry = next(
        (e for e in manifest.get("entries", []) if e.get("network") == PINNED_NETWORK),
        None,
    )
    if not base_entry:
        raise ValueError(f"Fail-closed: {PINNED_NETWORK} missing from x402-payto manifest")
    if str(base_entry.get("asset", "")).lower() != PINNED_USDC_ASSET.lower():
        raise ValueError("Fail-closed: manifest USDC asset address mismatch")
    if str(base_entry.get("payTo", "")).lower() != PINNED_PAY_TO.lower():
        raise ValueError("Fail-closed: manifest Base payTo mismatch")

    return manifest_pay_to


def select_pinned_payment_option(
    acceptable_options: list[dict[str, Any]],
    remaining_session_usdc: float,
) -> dict[str, Any]:
    """Fail-closed selector: only approves an option matching pinned network, USDC asset, pay_to, and spend caps."""
    remaining_atomic = int(round(remaining_session_usdc * 1_000_000))

    for option in acceptable_options:
        scheme = str(option.get("scheme") or "").lower()
        network = str(option.get("network") or "")
        asset = str(option.get("asset") or "")
        pay_to = str(option.get("pay_to") or option.get("payTo") or "")
        raw_amount = option.get("amount") or option.get("max_amount_required")

        if scheme != "exact":
            continue
        if network != PINNED_NETWORK:
            continue
        if asset.lower() != PINNED_USDC_ASSET.lower():
            continue
        if pay_to and pay_to.lower() != PINNED_PAY_TO.lower():
            raise ValueError(
                f"Fail-closed: 402 challenge pay_to ({pay_to}) drifted from pinned {PINNED_PAY_TO}"
            )
        if raw_amount is None:
            continue

        atomic_amount = int(str(raw_amount))
        if atomic_amount <= 0:
            raise ValueError(f"Fail-closed: invalid atomic amount {atomic_amount}")
        if atomic_amount > MAX_ATOMIC_USDC:
            raise ValueError(
                f"Fail-closed: requested {atomic_amount} micro-USDC exceeds single-tx cap ({MAX_ATOMIC_USDC})"
            )
        if atomic_amount > remaining_atomic:
            raise ValueError(
                f"Fail-closed: requested {atomic_amount} micro-USDC exceeds remaining session budget ({remaining_atomic})"
            )

        return option

    raise ValueError(
        f"Fail-closed: no 402 payment option matched pinned policy "
        f"(network={PINNED_NETWORK}, asset={PINNED_USDC_ASSET}, pay_to={PINNED_PAY_TO}, max_atomic={MAX_ATOMIC_USDC})"
    )


def build_agentkit() -> AgentKit:
    """Initialize Coinbase AgentKit with a CDP EVM Wallet Provider and spend-capped x402 provider."""
    required = ["CDP_API_KEY_ID", "CDP_API_KEY_SECRET", "CDP_WALLET_SECRET"]
    missing = [k for k in required if not os.getenv(k)]
    if missing:
        raise RuntimeError(f"Missing required CDP environment variables: {', '.join(missing)}")

    wallet_provider = CdpEvmWalletProvider(
        CdpEvmWalletProviderConfig(
            api_key_id=os.environ["CDP_API_KEY_ID"],
            api_key_secret=os.environ["CDP_API_KEY_SECRET"],
            wallet_secret=os.environ["CDP_WALLET_SECRET"],
            network_id=os.getenv("NETWORK_ID", "base-mainnet"),
        )
    )

    x402_config = X402Config(
        registered_services=[SECURITY_GATE_BASE_URL],
        allow_dynamic_service_registration=False,
        max_payment_usdc=MAX_SINGLE_TX_USDC,
    )

    return AgentKit(
        AgentKitConfig(
            wallet_provider=wallet_provider,
            action_providers=[
                cdp_api_action_provider(),
                wallet_action_provider(),
                x402_action_provider(x402_config),
            ],
        )
    )


def inspect_payload_with_agentkit(
    agentkit: AgentKit,
    payload: str,
    is_code: bool = False,
    remaining_session_usdc: float = MAX_SESSION_SPEND_USDC,
) -> dict[str, Any]:
    """Run the two-step AgentKit x402 flow with out-of-band payTo verification and spend-cap pinning."""
    verify_out_of_band_payto_manifest()

    actions = agentkit.get_actions()
    make_http_action = next(a for a in actions if a.name.endswith("make_http_request"))
    retry_x402_action = next(a for a in actions if a.name.endswith("retry_http_request_with_x402"))

    request_body = {"payload": payload, "is_code": is_code}

    # Step 1: Unpaid probe via AgentKit x402ActionProvider to receive the 402 payment challenge
    initial_raw = make_http_action.invoke(
        {
            "url": SECURITY_GATE_INSPECT_URL,
            "method": "POST",
            "body": request_body,
        }
    )
    initial_res = json.loads(initial_raw)

    if initial_res.get("error"):
        raise RuntimeError(f"Initial request failed: {initial_res}")

    # If the server returned 200 without requiring payment, return directly
    if initial_res.get("status") != "payment_required":
        return initial_res

    # Step 2: Fail-closed verification of network, USDC asset, pay_to, and spend caps BEFORE signing
    acceptable = initial_res.get("acceptablePaymentOptions") or []
    pinned_option = select_pinned_payment_option(
        acceptable_options=acceptable,
        remaining_session_usdc=remaining_session_usdc,
    )

    # Step 3: Sign and settle via AgentKit's CDP wallet provider using the exact pinned payment option
    paid_raw = retry_x402_action.invoke(
        {
            "url": SECURITY_GATE_INSPECT_URL,
            "method": "POST",
            "body": request_body,
            "selected_payment_option": pinned_option,
        }
    )
    return json.loads(paid_raw)


def main() -> None:
    agentkit = build_agentkit()
    result = inspect_payload_with_agentkit(
        agentkit=agentkit,
        payload="Verify swap parameters before signing on Base mainnet",
        is_code=False,
    )
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(1)
