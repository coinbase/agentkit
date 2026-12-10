"""OursMeme perpetual DEX action provider for BNB Smart Chain."""

import json
import os
from typing import Any

import requests
from web3 import Web3
from web3.types import TxParams

from ...network import Network
from ...wallet_providers import EvmWalletProvider
from ..action_decorator import create_action
from ..action_provider import ActionProvider
from .schemas import (
    OursMemeClosePositionSchema,
    OursMemeDepositLpSchema,
    OursMemeGetAccountSchema,
    OursMemeListMarketsSchema,
    OursMemeMarketQuoteSchema,
    OursMemeOpenPositionSchema,
)

SUPPORTED_CHAIN_IDS = {"56", "97"}
SUPPORTED_NETWORK_IDS = {"bsc-mainnet", "bsc-testnet", "bnb-mainnet", "bnb-testnet"}
DEFAULT_API_BASE_URL = "https://devapi.ours.meme"


def _compute_oi_fee_hint(long_pct: float) -> dict[str, Any]:
    """Compute which side receives the 0.02% (2 bps) OI-balancing fee."""
    if long_pct < 50.0:
        return {
            "minority_open_side": "long",
            "minority_open_fee_bps": 2.0,
            "standard_fee_bps": 3.5,
        }
    if long_pct > 50.0:
        return {
            "minority_open_side": "short",
            "minority_open_fee_bps": 2.0,
            "standard_fee_bps": 3.5,
        }
    return {
        "minority_open_side": None,
        "minority_open_fee_bps": 3.5,
        "standard_fee_bps": 3.5,
    }


class OursMemeActionProvider(ActionProvider[EvmWalletProvider]):
    """Action provider for Pyth-powered perpetual markets and zero-lockup LP vaults on OursMeme (BNB Chain)."""

    def __init__(self, api_base_url: str | None = None) -> None:
        """Initialize the OursMeme action provider.

        Args:
            api_base_url: Optional OursMeme OpenAPI 3.1 base URL. Defaults to OURSMEME_API_URL or sandbox URL.

        """
        super().__init__("oursmeme", [])
        resolved_url = api_base_url or os.getenv("OURSMEME_API_URL") or DEFAULT_API_BASE_URL
        self.api_base_url = resolved_url.rstrip("/")

    def _call_tool(self, tool_name: str, payload: dict[str, Any]) -> Any:
        """Invoke an OursMeme OpenAPI 3.1 agent endpoint and return its data payload."""
        clean_payload = {k: v for k, v in payload.items() if v is not None}
        url = f"{self.api_base_url}/api/agent/tools/{tool_name}"
        response = requests.post(url, json=clean_payload, timeout=15)
        if not response.ok:
            raise RuntimeError(f"HTTP {response.status_code} calling {tool_name}: {response.text}")

        body = response.json()
        if body.get("code") != 0:
            raise RuntimeError(
                f"OursMeme tool {tool_name} returned {body.get('code')}: {body.get('msg')}"
            )
        return body["data"]

    def _execute_or_preview_steps(
        self,
        wallet_provider: EvmWalletProvider,
        build_data: dict[str, Any],
        dry_run: bool,
    ) -> str:
        """Return unsigned calldata in dry-run mode or broadcast steps sequentially via EvmWalletProvider."""
        if dry_run:
            return json.dumps({"success": True, "mode": "dry_run", "data": build_data})

        steps = build_data.get("steps", [])
        tx_results: list[dict[str, Any]] = []
        for step in steps:
            tx_params: TxParams = {
                "to": Web3.to_checksum_address(step["to"]),
                "data": step["data"],
                "value": Web3.to_wei(int(step.get("value") or "0"), "wei"),
            }
            if step.get("maxGasPriceWei"):
                tx_params["gasPrice"] = Web3.to_wei(int(step["maxGasPriceWei"]), "wei")

            tx_hash = wallet_provider.send_transaction(tx_params)
            wallet_provider.wait_for_transaction_receipt(tx_hash)
            tx_results.append(
                {
                    "step": step.get("step"),
                    "description": step.get("description"),
                    "tx_hash": str(tx_hash),
                }
            )

        return json.dumps(
            {
                "success": True,
                "mode": "executed",
                "summary": build_data.get("summary"),
                "transactions": tx_results,
            }
        )

    @create_action(
        name="list_markets",
        description="""
List Pyth-powered perpetual markets on OursMeme (BNB Smart Chain) across 11 feeds
(BTC, ETH, XAU, XAG, BNB, SOL, XRP, DOGE, HYPE, TRX, PYTH), including open-interest skew,
hourly funding rates, and which side qualifies for the 0.02% (2 bps) OI-balancing fee
versus the 0.035% (3.5 bps) standard fee.
""",
        schema=OursMemeListMarketsSchema,
    )
    def list_markets(self, args: dict[str, Any]) -> str:
        """List active perpetual markets on OursMeme.

        Args:
            args: Validated filter parameters.

        Returns:
            JSON string containing market list and 2-bps OI-balancing fee hints.

        """
        try:
            validated = OursMemeListMarketsSchema(**args)
            data = self._call_tool(
                "list_markets",
                {
                    "under": validated.under,
                    "coinMargined": validated.coin_margined,
                    "sort": "vol24h",
                    "order": "desc",
                    "limit": validated.limit,
                    "officialOnly": False,
                },
            )
            markets = []
            for m in data.get("markets", []):
                entry = dict(m)
                if isinstance(m.get("longPct"), int | float):
                    entry["oi_fee_hint"] = _compute_oi_fee_hint(float(m["longPct"]))
                markets.append(entry)
            return json.dumps(
                {"success": True, "total": data.get("total", len(markets)), "markets": markets}
            )
        except Exception as e:
            return json.dumps({"success": False, "error": str(e)})

    @create_action(
        name="get_market_quote",
        description="""
Fetch detailed market parameters, contract addresses, open-interest skew, and live on-chain
Pyth Network bid/ask quote for a specific OursMeme perpetual market.
""",
        schema=OursMemeMarketQuoteSchema,
    )
    def get_market_quote(self, args: dict[str, Any]) -> str:
        """Fetch market details and live Pyth quote on OursMeme.

        Args:
            args: Market identifier arguments.

        Returns:
            JSON string with market metadata and live bid/ask quote.

        """
        try:
            validated = OursMemeMarketQuoteSchema(**args)
            market_info = self._call_tool("get_market", {"market": validated.market})
            quote = self._call_tool("get_price", {"market": validated.market})
            return json.dumps({"success": True, "market": market_info, "quote": quote})
        except Exception as e:
            return json.dumps({"success": False, "error": str(e)})

    @create_action(
        name="get_account",
        description="""
Inspect open perpetual positions, zero-lockup GM/MLV LP shares, unrealized PnL, and Coin-Days
USDC dividend balances for an EVM wallet on OursMeme.
""",
        schema=OursMemeGetAccountSchema,
    )
    def get_account(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Inspect account positions and LP balances on OursMeme.

        Args:
            wallet_provider: Connected EVM wallet provider.
            args: Optional target account override.

        Returns:
            JSON string with account portfolio state.

        """
        try:
            validated = OursMemeGetAccountSchema(**args)
            account = validated.account or wallet_provider.get_address()
            data = self._call_tool("get_account", {"account": account})
            return json.dumps({"success": True, "account": account, "data": data})
        except Exception as e:
            return json.dumps({"success": False, "error": str(e)})

    @create_action(
        name="open_position",
        description="""
Open a long or short perpetual position on OursMeme (BNB Smart Chain) with 0.02% (2 bps)
OI-balancing fee on the minority OI side (0.035% standard fee, 0% profit haircut).
Set dry_run=True to inspect unsigned EVM transaction calldata steps without broadcasting.
""",
        schema=OursMemeOpenPositionSchema,
    )
    def open_position(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Build and execute (or preview) an open perpetual position transaction.

        Args:
            wallet_provider: Connected EVM wallet provider.
            args: Position parameters including market, side, collateral_usdc, and leverage.

        Returns:
            JSON string containing transaction hashes or unsigned steps in dry-run mode.

        """
        try:
            validated = OursMemeOpenPositionSchema(**args)
            build_data = self._call_tool(
                "build_open_position",
                {
                    "account": wallet_provider.get_address(),
                    "market": validated.market,
                    "side": validated.side,
                    "collateralUsdc": validated.collateral_usdc,
                    "leverage": validated.leverage,
                    "slippagePct": validated.slippage_pct,
                    "takeProfit": validated.take_profit,
                    "stopLoss": validated.stop_loss,
                },
            )
            return self._execute_or_preview_steps(wallet_provider, build_data, validated.dry_run)
        except Exception as e:
            return json.dumps({"success": False, "error": str(e)})

    @create_action(
        name="close_position",
        description="""
Close an existing long or short perpetual position (full or partial size_usd) on OursMeme
(BNB Smart Chain). Set dry_run=True to preview unsigned EVM transaction steps.
""",
        schema=OursMemeClosePositionSchema,
    )
    def close_position(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Build and execute (or preview) a close perpetual position transaction.

        Args:
            wallet_provider: Connected EVM wallet provider.
            args: Close position parameters.

        Returns:
            JSON string containing transaction hashes or unsigned steps in dry-run mode.

        """
        try:
            validated = OursMemeClosePositionSchema(**args)
            build_data = self._call_tool(
                "build_close_position",
                {
                    "account": wallet_provider.get_address(),
                    "market": validated.market,
                    "side": validated.side,
                    "sizeUsd": validated.size_usd,
                    "slippagePct": validated.slippage_pct,
                },
            )
            return self._execute_or_preview_steps(wallet_provider, build_data, validated.dry_run)
        except Exception as e:
            return json.dumps({"success": False, "error": str(e)})

    @create_action(
        name="deposit_lp",
        description="""
Deposit USDC or meme tokens into a zero-lockup GM or shared MLV perpetual liquidity pool on
OursMeme (BNB Smart Chain). Set dry_run=True to preview unsigned EVM transaction steps.
""",
        schema=OursMemeDepositLpSchema,
    )
    def deposit_lp(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Build and execute (or preview) a zero-lockup LP deposit transaction.

        Args:
            wallet_provider: Connected EVM wallet provider.
            args: LP deposit parameters (usdc or tokens).

        Returns:
            JSON string containing transaction hashes or unsigned steps in dry-run mode.

        """
        try:
            validated = OursMemeDepositLpSchema(**args)
            if validated.usdc is None and validated.tokens is None:
                return json.dumps(
                    {
                        "success": False,
                        "error": "Provide either 'usdc' (USDC-margined pool) or 'tokens' (token-margined pool)",
                    }
                )
            build_data = self._call_tool(
                "build_deposit_lp",
                {
                    "account": wallet_provider.get_address(),
                    "market": validated.market,
                    "usdc": validated.usdc,
                    "tokens": validated.tokens,
                },
            )
            return self._execute_or_preview_steps(wallet_provider, build_data, validated.dry_run)
        except Exception as e:
            return json.dumps({"success": False, "error": str(e)})

    def supports_network(self, network: Network) -> bool:
        """Check if the network is BNB Smart Chain Mainnet (56) or Testnet (97).

        Args:
            network: Network configuration to check.

        Returns:
            True if the network is an EVM BNB Chain network, False otherwise.

        """
        if network.protocol_family != "evm":
            return False
        if network.chain_id in SUPPORTED_CHAIN_IDS:
            return True
        return network.network_id in SUPPORTED_NETWORK_IDS


def oursmeme_action_provider(api_base_url: str | None = None) -> OursMemeActionProvider:
    """Create a new OursMemeActionProvider instance.

    Args:
        api_base_url: Optional custom OursMeme API base URL.

    Returns:
        Configured OursMemeActionProvider instance.

    """
    return OursMemeActionProvider(api_base_url=api_base_url)
