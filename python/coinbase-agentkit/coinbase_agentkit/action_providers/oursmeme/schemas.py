"""Schemas for OursMeme perpetual DEX action provider."""

from typing import Literal

from pydantic import BaseModel, Field


class OursMemeListMarketsSchema(BaseModel):
    """Input schema for listing Pyth-powered perpetual markets on OursMeme."""

    under: str | None = Field(
        default=None,
        description=(
            "Optional underlying Pyth asset symbol such as BTC, ETH, XAU, XAG, BNB, SOL, XRP, "
            "DOGE, HYPE, TRX, or PYTH"
        ),
    )
    coin_margined: bool = Field(
        default=False,
        description="Whether to query meme-token-margined perpetual markets instead of USDC-margined markets",
    )
    limit: int = Field(
        default=20,
        ge=1,
        le=100,
        description="Maximum number of perpetual markets to return",
    )


class OursMemeMarketQuoteSchema(BaseModel):
    """Input schema for fetching market details and live Pyth bid/ask quotes."""

    market: str = Field(
        ...,
        description="Market contract address, short slug, token address, or official underlying symbol (e.g. BTC)",
    )


class OursMemeGetAccountSchema(BaseModel):
    """Input schema for inspecting open positions, LP shares, and USDC dividends."""

    account: str | None = Field(
        default=None,
        description="Optional EVM address to inspect; defaults to the connected wallet address",
    )


class OursMemeOpenPositionSchema(BaseModel):
    """Input schema for opening a perpetual position on OursMeme."""

    market: str = Field(
        ...,
        description="Market contract address, short slug, token address, or official underlying symbol",
    )
    side: Literal["long", "short"] = Field(
        ...,
        description="Position direction: 'long' or 'short'",
    )
    collateral_usdc: float = Field(
        ...,
        ge=10.0,
        description="Collateral value in USD (minimum 10 USDC for USDC-margined markets)",
    )
    leverage: float = Field(
        ...,
        ge=1.0,
        le=1000.0,
        description="Leverage multiplier within the market limit",
    )
    slippage_pct: float = Field(
        default=0.3,
        ge=0.01,
        le=10.0,
        description="Maximum acceptable slippage percentage (default 0.3)",
    )
    take_profit: float | None = Field(
        default=None,
        gt=0.0,
        description="Optional take-profit trigger price",
    )
    stop_loss: float | None = Field(
        default=None,
        gt=0.0,
        description="Optional stop-loss trigger price",
    )
    dry_run: bool = Field(
        default=False,
        description="When true, returns unsigned EVM transaction calldata steps without broadcasting",
    )


class OursMemeClosePositionSchema(BaseModel):
    """Input schema for closing an open perpetual position on OursMeme."""

    market: str = Field(
        ...,
        description="Market contract address, short slug, token address, or official underlying symbol",
    )
    side: Literal["long", "short"] = Field(
        ...,
        description="Existing position side to close: 'long' or 'short'",
    )
    size_usd: float | None = Field(
        default=None,
        gt=0.0,
        description="Optional USD notional size to partially close; omit to close 100% of the position",
    )
    slippage_pct: float = Field(
        default=0.3,
        ge=0.01,
        le=10.0,
        description="Maximum acceptable slippage percentage (default 0.3)",
    )
    dry_run: bool = Field(
        default=False,
        description="When true, returns unsigned EVM transaction calldata steps without broadcasting",
    )


class OursMemeDepositLpSchema(BaseModel):
    """Input schema for depositing liquidity into a zero-lockup GM/MLV pool on OursMeme."""

    market: str = Field(
        ...,
        description="Market contract address, short slug, token address, or official underlying symbol",
    )
    usdc: float | None = Field(
        default=None,
        gt=0.0,
        description="USDC amount to deposit into a zero-lockup USDC-margined GM/MLV vault",
    )
    tokens: float | None = Field(
        default=None,
        gt=0.0,
        description="Token amount to deposit into a zero-lockup token-margined vault",
    )
    dry_run: bool = Field(
        default=False,
        description="When true, returns unsigned EVM transaction calldata steps without broadcasting",
    )
