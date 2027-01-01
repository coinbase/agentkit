"""Triqee action provider for Coinbase AgentKit."""

import json
import os
import re
from typing import Any
from urllib.parse import quote

from ...network import Network
from ...wallet_providers import EvmWalletProvider
from ..action_decorator import create_action
from ..action_provider import ActionProvider
from .constants import (
    DEFAULT_GATEWAY_URL,
    DEMO_SESSION_TIMEOUT_SECONDS,
    REQUEST_TIMEOUT_SECONDS,
    SUPPORTED_NETWORKS,
    USER_AGENT,
)
from .schemas import (
    GetB20InstitutionalCarrySchema,
    GetLeadLagDivergenceSchema,
    SimulateFlashflowArbitrageSchema,
)
from .utils import (
    fetch_gateway_json,
    sanitize_error_message,
    sanitize_leadlag_response,
    sanitize_payment_challenge,
    sanitize_session_token,
    sanitize_simulation_response,
    sanitize_venues_response,
    validate_gateway_url,
)


class TriqeeActionProvider(ActionProvider[EvmWalletProvider]):
    """Action provider for Triqee lead-lag alpha, FlashFlow simulation, and B20 RWA venues."""

    def __init__(
        self,
        gateway_url: str | None = None,
        session_token: str | None = None,
    ) -> None:
        super().__init__("triqee", [])
        raw_gateway_url = gateway_url or os.getenv("TRIQEE_GATEWAY_URL") or DEFAULT_GATEWAY_URL
        self.gateway_url = validate_gateway_url(raw_gateway_url)

        raw_session_token = session_token or os.getenv("TRIQEE_SESSION_TOKEN")
        if raw_session_token:
            sanitized_token = sanitize_session_token(raw_session_token)
            if not sanitized_token:
                raise ValueError("Invalid Triqee session token.")
            self.session_token: str | None = sanitized_token
        else:
            self.session_token = None

    @create_action(
        name="get_leadlag_divergence",
        description="""Fetch real-time lead-lag dislocation alpha between Tokyo CEX orderbooks (Binance/Bybit TY3) and Base L2 DEX pools (Uniswap V3, Aerodrome, PancakeSwap).
Returns spread in basis points (bps), signal direction, and capture confidence.
Supports RFC-402 micropayments ($0.001 USDC). Use demo=true for a preview session pass.""",
        schema=GetLeadLagDivergenceSchema,
    )
    def get_leadlag_divergence(self, args: dict[str, Any]) -> str:
        """Fetch Tokyo CEX vs Base DEX lead-lag dislocation metrics.

        Args:
            args: Input arguments matching GetLeadLagDivergenceSchema.

        Returns:
            JSON string with sanitized divergence data, payment challenge, or error.

        """
        validated_args = GetLeadLagDivergenceSchema(**args)
        query = f"?pair={quote(validated_args.pair, safe='')}" if validated_args.pair else ""
        url = f"{self.gateway_url}/api/v1/alpha/tokyo-divergence{query}"
        headers = {
            "User-Agent": USER_AGENT,
            "Accept": "application/json",
        }

        if validated_args.demo:
            try:
                demo_status, demo_data = fetch_gateway_json(
                    f"{self.gateway_url}/api/v1/alpha/verify-session?demo=true",
                    headers=headers,
                    timeout_seconds=DEMO_SESSION_TIMEOUT_SECONDS,
                )
                if demo_status == 200 and isinstance(demo_data, dict):
                    demo_token = sanitize_session_token(demo_data.get("session_token"))
                    if demo_token:
                        headers["X-Session-Token"] = demo_token
            except Exception:
                # Fall through to standard query when preview session retrieval fails
                pass
        elif self.session_token:
            headers["X-Session-Token"] = self.session_token

        try:
            status_code, payload = fetch_gateway_json(
                url,
                headers=headers,
                timeout_seconds=REQUEST_TIMEOUT_SECONDS,
                parse_statuses=(200, 402),
            )
            if status_code == 200:
                return json.dumps(sanitize_leadlag_response(payload), indent=2)
            if status_code == 402:
                return json.dumps(
                    {
                        "status": "PAYMENT_REQUIRED",
                        "protocol": "RFC-402",
                        "network": "Base Mainnet (Chain ID 8453)",
                        "message": "Triqee Tokyo Alpha requires a 0.001 USDC on-chain micropayment.",
                        "payment_details": sanitize_payment_challenge(payload),
                        "instructions": (
                            "Transfer $0.001 USDC to recipient address on Base and pass "
                            "tx_hash in X-402-Tx-Hash header."
                        ),
                    },
                    indent=2,
                )
            return json.dumps({"error": f"Gateway returned HTTP status {status_code}."}, indent=2)
        except Exception as exc:
            return json.dumps(
                {"error": f"Failed to query Triqee gateway: {sanitize_error_message(exc)}"},
                indent=2,
            )

    @create_action(
        name="simulate_flashflow_arbitrage",
        description="""Simulate zero-capital FlashFlow arbitrage routing on Base Mainnet across Uniswap V3, Aerodrome Slipstream, Curve, and PancakeSwap.
Validates off-chain profitability and revert safety.
Inputs:
- pair: Trading pair corridor ('cbbtc_usdc', 'weth_usdc', 'soeth_weth', 'cbeth_weth', 'triangular', 'b20_tbill', 'b20_gs_repo')
- notional_usd: Trade notional size in USD (default: 1000.0)""",
        schema=SimulateFlashflowArbitrageSchema,
    )
    def simulate_flashflow_arbitrage(self, args: dict[str, Any]) -> str:
        """Simulate atomic FlashFlow arbitrage routing on Base.

        Args:
            args: Input arguments matching SimulateFlashflowArbitrageSchema.

        Returns:
            JSON string with sanitized simulation results or error.

        """
        validated_args = SimulateFlashflowArbitrageSchema(**args)
        corridor = re.sub(r"[/\s-]+", "_", validated_args.pair.strip().lower())
        url = (
            f"{self.gateway_url}/api/v1/router/quote"
            f"?corridor={quote(corridor, safe='')}"
            f"&tranche={quote(str(validated_args.notional_usd), safe='')}"
        )
        headers = {
            "User-Agent": USER_AGENT,
            "Accept": "application/json",
        }

        try:
            status_code, payload = fetch_gateway_json(
                url,
                headers=headers,
                timeout_seconds=REQUEST_TIMEOUT_SECONDS,
            )
            if status_code == 200:
                return json.dumps(sanitize_simulation_response(payload), indent=2)
            return json.dumps(
                {"error": f"Simulation failed with HTTP status {status_code}."}, indent=2
            )
        except Exception as exc:
            return json.dumps(
                {"error": f"Simulation error: {sanitize_error_message(exc)}"}, indent=2
            )

    @create_action(
        name="get_b20_institutional_carry",
        description="""Query live carry yields and venue metadata for institutional Real World Assets (RWAs) on Base B20 from the Triqee gateway.
Filters by asset_class: TREASURY, REPO, EQUITY, or ALL.""",
        schema=GetB20InstitutionalCarrySchema,
    )
    def get_b20_institutional_carry(self, args: dict[str, Any]) -> str:
        """Query live B20 institutional RWA carry venues from the Triqee gateway.

        Args:
            args: Input arguments matching GetB20InstitutionalCarrySchema.

        Returns:
            JSON string with sanitized live B20 venues or error.

        """
        validated_args = GetB20InstitutionalCarrySchema(**args)
        asset_class = validated_args.asset_class
        query = f"?asset_class={quote(asset_class, safe='')}" if asset_class != "ALL" else ""
        url = f"{self.gateway_url}/api/v1/router/venues{query}"
        headers = {
            "User-Agent": USER_AGENT,
            "Accept": "application/json",
        }

        try:
            status_code, payload = fetch_gateway_json(
                url,
                headers=headers,
                timeout_seconds=REQUEST_TIMEOUT_SECONDS,
            )
            if status_code == 200:
                return json.dumps(sanitize_venues_response(payload, asset_class), indent=2)
            return json.dumps(
                {"error": f"Failed to fetch B20 carry venues: HTTP status {status_code}."},
                indent=2,
            )
        except Exception as exc:
            return json.dumps(
                {"error": f"Failed to fetch B20 carry data: {sanitize_error_message(exc)}"},
                indent=2,
            )

    def supports_network(self, network: Network) -> bool:
        """Check if the network is supported by Triqee (Base Mainnet or Base Sepolia).

        Args:
            network: Network configuration to check.

        Returns:
            True for Base Mainnet or Base Sepolia EVM networks, False otherwise.

        """
        return network.protocol_family == "evm" and network.network_id in SUPPORTED_NETWORKS


def triqee_action_provider(
    gateway_url: str | None = None,
    session_token: str | None = None,
) -> TriqeeActionProvider:
    """Create a new TriqeeActionProvider instance.

    Args:
        gateway_url: Optional custom HTTPS gateway base URL.
        session_token: Optional session token for authenticated requests.

    Returns:
        Configured TriqeeActionProvider instance.

    """
    return TriqeeActionProvider(gateway_url=gateway_url, session_token=session_token)
