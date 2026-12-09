"""SafeToCall action provider: check an EVM contract before sending a transaction to it."""

from __future__ import annotations

import json
import math
import os
from typing import Any

import requests
from web3 import Web3
from x402 import x402ClientSync
from x402.http.clients.requests import x402_requests
from x402.mechanisms.evm import EthAccountSigner
from x402.mechanisms.evm.exact.register import register_exact_evm_client

from ...network import Network
from ...wallet_providers.evm_wallet_provider import EvmWalletProvider
from ..action_decorator import create_action
from ..action_provider import ActionProvider
from ..x402.utils import get_x402_networks
from .constants import DEFAULT_API_URL, FREE_TIER_HEADER
from .schemas import CheckContractBeforeSendSchema, SafeToCallConfig
from .utils import (
    build_check_url,
    format_answer,
    free_tier_message,
    parse_body,
    parse_payment_required,
    summarize_payment_options,
    utc_day,
)

DESCRIPTION = """
Checks an EVM smart contract with the SafeToCall API (read-only; sends no transaction): whether its code changed recently (for example a proxy upgrade), whether a timelock change is queued against it and when it can execute, and who can change it (single key, multisig with threshold, or timelock with delay). Useful before sending a transaction to a contract.
Inputs: address (0x + 40 hex); chain_id (optional: 1, 8453, 42161, 10, 137 or 56; defaults to the chain id of the wallet's network); days (optional look-back window, 1-365, default 7).
Output: JSON with verdict (no_flags_found, caution or stop), reason, checked_at_block, evidence links, not_checked and unknowns, and a signature over the answer. no_flags_found means no listed check raised a warning signal; it is not an audit and does not cover phishing, malware or logic bugs. verdict is null when the answer has no usable verdict (unrecognized value or malformed answer).
Paid per call over x402 (USDC) or via a daily free tier; if neither is configured, the output holds the HTTP 402 payment requirements instead of a verdict.
"""

STATUS_MESSAGES = {
    400: "Bad request: invalid address, chain, days or unknown parameter (not charged)",
    422: "Invalid parameter (not charged)",
    429: "Rate limited",
    503: "Chain data unavailable (not charged)",
}


class SafeToCallActionProvider(ActionProvider[EvmWalletProvider]):
    """Checks an EVM contract with the SafeToCall API (read-only)."""

    def __init__(self, config: SafeToCallConfig | None = None):
        """Initialize the SafeToCall action provider.

        Args:
            config: Optional configuration (API base URL, payment and free-tier options)

        """
        super().__init__("safetocall", [])
        config = config or SafeToCallConfig()
        self._config = config
        self._api_base_url = (
            config.api_base_url or os.getenv("SAFETOCALL_API_URL") or DEFAULT_API_URL
        )
        self._free_tier_cache: tuple[str, str] | None = None

    @create_action(
        name="check_contract_before_send",
        description=DESCRIPTION,
        schema=CheckContractBeforeSendSchema,
    )
    def check_contract_before_send(
        self, wallet_provider: EvmWalletProvider, args: dict[str, Any]
    ) -> str:
        """Check a contract with SafeToCall.

        Args:
            wallet_provider: Wallet provider (chain id, optional payment and free-tier signature)
            args: address, optional chain_id and optional days

        Returns:
            str: JSON with the answer, the 402 payment requirements, or an error description

        """
        try:
            validated = CheckContractBeforeSendSchema(**args)
        except ValueError as e:
            return json.dumps({"error": True, "message": "Invalid input", "details": str(e)})

        try:
            chain_id = validated.chain_id or self._wallet_chain_id(wallet_provider)
            if chain_id is None:
                return json.dumps(
                    {
                        "error": True,
                        "message": "Chain id not available",
                        "details": "No chain_id was given and the connected wallet's network has no numeric chain id.",
                    },
                    indent=2,
                )

            url = build_check_url(self._api_base_url, chain_id, validated.address, validated.days)
            headers = {"accept": "application/json"}

            free_tier_error = None
            if self._config.use_free_tier:
                try:
                    headers[FREE_TIER_HEADER] = self._free_tier_header(wallet_provider)
                except Exception as e:
                    free_tier_error = str(e)

            session = self._build_session(wallet_provider)
            response = session.get(
                url,
                headers=headers,
                timeout=self._config.timeout_seconds,
                allow_redirects=False,
            )
            body_text = response.text

            if response.status_code == 402:
                required = parse_payment_required(
                    response.headers.get("payment-required")
                    or response.headers.get("x-payment-required"),
                    body_text,
                )
                return json.dumps(
                    {
                        "error": True,
                        "status": 402,
                        "message": "Payment required",
                        "details": "SafeToCall answered HTTP 402: this check is paid per call over x402. No verdict was returned and nothing was charged.",
                        "paymentOptions": summarize_payment_options(required),
                        "freeTier": response.headers.get("x-safetocall-free-tier"),
                        "freeTierRejected": response.headers.get("x-safetocall-free-rejected")
                        or free_tier_error,
                        "providerPaymentConfig": {
                            "payWithWallet": self._config.pay_with_wallet,
                            "maxPaymentUsdc": self._config.max_payment_usdc
                            if self._config.pay_with_wallet
                            else None,
                            "useFreeTier": self._config.use_free_tier,
                            "customSession": self._config.session is not None,
                        },
                    },
                    indent=2,
                )

            if not 200 <= response.status_code < 300:
                return json.dumps(
                    {
                        "error": True,
                        "status": response.status_code,
                        "message": STATUS_MESSAGES.get(
                            response.status_code,
                            f"SafeToCall API error (HTTP {response.status_code})",
                        ),
                        "details": parse_body(body_text),
                    },
                    indent=2,
                )

            answer = json.loads(body_text)
            formatted = format_answer(answer, chain_id, validated.address, validated.days)
            remaining = response.headers.get("x-safetocall-free-remaining")
            if remaining is not None and str(remaining).isdigit():
                formatted["free_tier_remaining_today"] = int(remaining)
            return json.dumps(formatted, indent=2)
        except requests.Timeout as e:
            return json.dumps(
                {
                    "error": True,
                    "message": "SafeToCall request timed out (no verdict)",
                    "details": f"{e}. A brand-new contract or token can take up to ~25 s to check; "
                    "keep timeout_seconds at 30 or more.",
                },
                indent=2,
            )
        except Exception as e:
            return json.dumps(
                {"error": True, "message": "SafeToCall request failed", "details": str(e)},
                indent=2,
            )

    def supports_network(self, network: Network) -> bool:
        """Check if the network is supported (EVM networks).

        Args:
            network: The network to check

        Returns:
            bool: True for EVM networks

        """
        return network.protocol_family == "evm"

    def _wallet_chain_id(self, wallet_provider: EvmWalletProvider) -> int | None:
        """Read the numeric chain id of the wallet's network."""
        raw = wallet_provider.get_network().chain_id
        if raw is None or not str(raw).isdigit():
            return None
        return int(raw)

    def _build_session(self, wallet_provider: EvmWalletProvider) -> Any:
        """Return the session used for a request (x402-paying when pay_with_wallet is set)."""
        base = self._config.session
        if not self._config.pay_with_wallet:
            return base if base is not None else requests

        max_payment_usdc = self._config.max_payment_usdc
        if not math.isfinite(max_payment_usdc) or max_payment_usdc < 0:
            raise ValueError(
                f"Invalid max_payment_usdc {max_payment_usdc!r}: must be a non-negative finite number"
            )

        # Same pattern as the x402 action provider: spend cap enforced against the server's
        # requirements and only payment options on the wallet's own network.
        client = x402ClientSync()
        client.set_spend_controls({"max_amount_per_payment": max_payment_usdc})
        wallet_networks = get_x402_networks(wallet_provider.get_network())

        def payment_policy(version: int, requirements: list[Any]) -> list[Any]:
            return [r for r in requirements if r.network in wallet_networks]

        client.register_policy(payment_policy)
        register_exact_evm_client(client, EthAccountSigner(wallet_provider.to_signer()))
        return x402_requests(client)

    def _free_tier_header(self, wallet_provider: EvmWalletProvider) -> str:
        """Return the X-SafeToCall-Free header value, signing once per UTC day."""
        address = Web3.to_checksum_address(wallet_provider.get_address())
        day = self._config.utc_day() if self._config.utc_day else utc_day()
        key = f"{address}|{day}"
        if self._free_tier_cache and self._free_tier_cache[0] == key:
            return self._free_tier_cache[1]
        signature = str(wallet_provider.sign_message(free_tier_message(address, day)))
        if not signature.startswith("0x"):
            signature = "0x" + signature
        header = f"{address}:{day}:{signature}"
        self._free_tier_cache = (key, header)
        return header


def safetocall_action_provider(config: SafeToCallConfig | None = None) -> SafeToCallActionProvider:
    """Create a SafeToCall action provider.

    Args:
        config: Optional configuration

    Returns:
        SafeToCallActionProvider: A new instance

    """
    return SafeToCallActionProvider(config)
