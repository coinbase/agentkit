"""Token verdict action provider.

Lets an agent check a token for rug-pull and honeypot risk before it trades. Each call is paid
per request over x402 (USDC on Base) from the agent's own wallet: no API key and no account.
"""

from __future__ import annotations

import json
import math
import re
from typing import Any
from urllib.parse import urlencode

from x402 import x402ClientSync
from x402.http.clients.requests import x402_requests
from x402.mechanisms.evm import EthAccountSigner
from x402.mechanisms.evm.exact.register import register_exact_evm_client

from ...network import Network
from ...wallet_providers.evm_wallet_provider import EvmWalletProvider
from ..action_decorator import create_action
from ..action_provider import ActionProvider
from .schemas import TokenVerdictSchema

DEFAULT_TOKEN_VERDICT_API_URL = "https://x402-seller-m8nx.onrender.com"
BASE_MAINNET = "eip155:8453"
EVM_ADDRESS = re.compile(r"^0x[a-fA-F0-9]{40}$")
SOLANA_MINT = re.compile(r"^[1-9A-HJ-NP-Za-km-z]{32,44}$")


class TokenVerdictActionProvider(ActionProvider[EvmWalletProvider]):
    """Pre-trade token safety checks (grade A-F and full report), paid per call via x402."""

    def __init__(self, api_url: str | None = None, max_payment_usdc: float = 0.05):
        super().__init__("token_verdict", [])
        if not math.isfinite(max_payment_usdc) or max_payment_usdc < 0:
            raise ValueError("max_payment_usdc must be a non-negative finite number")
        self._api_url = (api_url or DEFAULT_TOKEN_VERDICT_API_URL).rstrip("/")
        self._max_payment_usdc = max_payment_usdc

    @create_action(
        name="get_token_verdict",
        description="""Check a token for rug-pull and honeypot risk BEFORE buying or swapping into it.
Returns a letter grade (A = no flags, B = soft flag or partial data, C = caution on an established token,
D = caution on a fresh launch, F = avoid), a one-line explanation, the top reasons, whether the token
can actually be sold (live sell simulation), its sell tax, and for fresh launches the probability it
rugs within 6 hours. Paid per call in USDC on Base via x402 (about $0.01) from this wallet.

Inputs:
- token_address: token contract address (0x…) or Solana mint
- chain: base (default), eth, bsc, polygon, arbitrum, optimism or solana

Treat grade F as do-not-trade. Not financial advice.""",
        schema=TokenVerdictSchema,
    )
    def get_token_verdict(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Get a graded verdict for a token.

        Args:
            wallet_provider: The wallet that pays for the call.
            args: The token address and chain.

        Returns:
            str: JSON string with the verdict, or an error message.

        """
        validated = TokenVerdictSchema(**args)
        return self._paid_get(wallet_provider, "/verdict", validated.token_address, validated.chain)

    @create_action(
        name="vet_token",
        description="""Full token safety report: clear / caution / avoid with every reason, live buy/sell simulation,
contract checks (mint, proxy, owner powers, LP lock), liquidity-drain trend, wash-trading check and market
data. Use when get_token_verdict is not enough detail. Paid per call in USDC on Base via x402 (about $0.02).

Inputs:
- token_address: token contract address (0x…) or Solana mint
- chain: base (default), eth, bsc, polygon, arbitrum, optimism or solana""",
        schema=TokenVerdictSchema,
    )
    def vet_token(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Get the full safety report for a token.

        Args:
            wallet_provider: The wallet that pays for the call.
            args: The token address and chain.

        Returns:
            str: JSON string with the report, or an error message.

        """
        validated = TokenVerdictSchema(**args)
        return self._paid_get(wallet_provider, "/vet", validated.token_address, validated.chain)

    def supports_network(self, network: Network) -> bool:
        """Payments settle in USDC on Base mainnet.

        Args:
            network: The network to check.

        Returns:
            bool: True for Base mainnet.

        """
        return network.protocol_family == "evm" and network.network_id == "base-mainnet"

    def _paid_get(
        self, wallet_provider: EvmWalletProvider, path: str, token_address: str, chain: str
    ) -> str:
        valid = (SOLANA_MINT if chain == "solana" else EVM_ADDRESS).match(token_address)
        if not valid:
            kind = "Solana mint" if chain == "solana" else "EVM token"
            return f'Error: "{token_address}" is not a valid {kind} address.'
        key = "tokenAddress" if path == "/verdict" else "address"
        url = f"{self._api_url}{path}?{urlencode({key: token_address, 'chain': chain})}"
        try:
            session = x402_requests(self._create_client(wallet_provider))
            response = session.get(url, allow_redirects=False, timeout=60)
            text = response.text
            if response.status_code == 404:
                return json.dumps(
                    {"success": False, "error": "no data for this token", "detail": text[:300]}
                )
            if not response.ok:
                return f"Error calling {path}: HTTP {response.status_code} {text[:300]}"
            return json.dumps({"success": True, **json.loads(text)})
        except Exception as e:
            return f"Error calling {path}: {e!s}"

    def _create_client(self, wallet_provider: EvmWalletProvider) -> x402ClientSync:
        client = x402ClientSync()
        client.set_spend_controls({"max_amount_per_payment": self._max_payment_usdc})

        def base_only(_version: int, requirements: list[Any]) -> list[Any]:
            return [r for r in requirements if getattr(r, "network", None) == BASE_MAINNET]

        client.register_policy(base_only)
        register_exact_evm_client(client, EthAccountSigner(wallet_provider.to_signer()))
        return client


def token_verdict_action_provider(
    api_url: str | None = None, max_payment_usdc: float = 0.05
) -> TokenVerdictActionProvider:
    """Create a TokenVerdictActionProvider.

    Args:
        api_url: Base URL of the token verdict API. Defaults to DEFAULT_TOKEN_VERDICT_API_URL.
        max_payment_usdc: Maximum USDC the agent may pay for a single call. Defaults to 0.05.

    Returns:
        TokenVerdictActionProvider: The provider.

    """
    return TokenVerdictActionProvider(api_url=api_url, max_payment_usdc=max_payment_usdc)
