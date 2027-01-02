"""UnitX action provider."""

import json
from typing import Any

import requests

from ...network import Network
from ...wallet_providers import WalletProvider
from ..action_decorator import create_action
from ..action_provider import ActionProvider
from .schemas import (
    AuditWalletForensicsSchema,
    ProveBaseStockPortfolioSchema,
    ScanPolymarketDislocationsSchema,
    VerifyPythonStrategySchema,
)

UNITX_BASE_URL = "https://unitxfi.com/openai/actions"


class UnitXActionProvider(ActionProvider[WalletProvider]):
    """Provides zero-auth quantitative strategy verification, Base stock proofs, and risk forensics."""

    def __init__(self) -> None:
        super().__init__("unitx", [])

    def _post_action(self, tool_name: str, payload: dict[str, Any]) -> str:
        """Send a read-only POST request to the UnitX public action gateway.

        Args:
            tool_name (str): Target UnitX operator name.
            payload (dict[str, Any]): Validated JSON request body.

        Returns:
            str: JSON string containing the response or error details.

        """
        url = f"{UNITX_BASE_URL}/{tool_name}?ch=coinbase-agentkit"
        try:
            response = requests.post(url, json=payload, timeout=25)
            if not response.ok:
                return json.dumps(
                    {
                        "success": False,
                        "error": f"HTTP error! status: {response.status_code}",
                    }
                )
            data = response.json()
            return json.dumps({"success": True, "data": data})
        except Exception as e:
            return json.dumps(
                {
                    "success": False,
                    "error": f"Error calling UnitX {tool_name}: {e!s}",
                }
            )

    @create_action(
        name="verify_python_strategy",
        description="""Verify and backtest a Python crypto trading strategy under 15bps real friction.

Inputs:
- code: Pure-compute Python module defining def on_tick(ctx) -> list[Intent]
- symbols: List of tickers such as ['BTC'] (optional)
- timeframe: Candle timeframe ('1h', '4h', or '1d', defaults to '4h')
- fee_bps: One-way slippage and fee friction in bps (>= 15.0)
""",
        schema=VerifyPythonStrategySchema,
    )
    def verify_python_strategy(self, args: dict[str, Any]) -> str:
        """Run L1 static lookahead check, L2 6-frame toxic fuzz, and L3 15bps backtest.

        Args:
            args (dict[str, Any]): Input arguments for strategy verification.

        Returns:
            str: A JSON string with verification results, fix_hint, or 5-line risk envelope.

        """
        validated = VerifyPythonStrategySchema(**args)
        return self._post_action(
            "strategy_verify_logic",
            {
                "code": validated.code,
                "symbols": validated.symbols,
                "timeframe": validated.timeframe,
                "fee_bps": validated.fee_bps,
            },
        )

    @create_action(
        name="prove_base_stock_portfolio",
        description="""Generate 3-stage Base Mainnet 0bps programmable US stock (NVDAc/TSLAc/AAPLc) risk proofs.

Inputs:
- symbols: Tokenized US stock tickers on Base Mainnet (chain_id 8453), e.g. ['NVDAc', 'TSLAc']
""",
        schema=ProveBaseStockPortfolioSchema,
    )
    def prove_base_stock_portfolio(self, args: dict[str, Any]) -> str:
        """Build SHA-256 risk proofs for Base B20 programmable US stock portfolios.

        Args:
            args (dict[str, Any]): Input arguments for Base tokenized stock proofs.

        Returns:
            str: A JSON string with 3-stage Base Mainnet stock portfolio proofs.

        """
        validated = ProveBaseStockPortfolioSchema(**args)
        return self._post_action(
            "base_programmable_stock_portfolio",
            {"symbols": validated.symbols},
        )

    @create_action(
        name="audit_hyperliquid_wallet",
        description="""Audit a public 0x Hyperliquid wallet address for 90-day PnL and fee drag.

Inputs:
- wallet_address: Public 0x EVM / Hyperliquid address (read-only, zero keys required)
""",
        schema=AuditWalletForensicsSchema,
    )
    def audit_hyperliquid_wallet(self, args: dict[str, Any]) -> str:
        """Run a read-only 6D PnL and fee-drag forensic audit on a public 0x wallet.

        Args:
            args (dict[str, Any]): Input arguments containing wallet_address.

        Returns:
            str: A JSON string with PnL, fee drag, and churn diagnostics.

        """
        validated = AuditWalletForensicsSchema(**args)
        return self._post_action(
            "sense_audit_wallet",
            {"wallet_address": validated.wallet_address},
        )

    @create_action(
        name="scan_polymarket_dislocations",
        description="""Scan live Polymarket CLOB V2 prediction markets for bundle discrepancies.

Inputs:
- limit: Number of candidates to return (1-10, defaults to 5)
""",
        schema=ScanPolymarketDislocationsSchema,
    )
    def scan_polymarket_dislocations(self, args: dict[str, Any]) -> str:
        """Scan live Polymarket CLOB V2 markets for bundle price gaps and Kelly sizing.

        Args:
            args (dict[str, Any]): Input arguments containing limit.

        Returns:
            str: A JSON string with live Polymarket dislocation candidates.

        """
        validated = ScanPolymarketDislocationsSchema(**args)
        return self._post_action("poly_scan_radar", {"limit": validated.limit})

    def supports_network(self, network: Network) -> bool:
        """Check if network is supported by UnitX."""
        return True


def unitx_action_provider() -> UnitXActionProvider:
    """Create a new UnitX action provider.

    Returns:
        UnitXActionProvider: A new UnitX action provider instance.

    """
    return UnitXActionProvider()
