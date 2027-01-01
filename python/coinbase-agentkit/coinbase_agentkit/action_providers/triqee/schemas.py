"""Pydantic schemas for the Triqee action provider."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class GetLeadLagDivergenceSchema(BaseModel):
    """Input argument schema for querying Tokyo CEX vs Base DEX lead-lag divergence."""

    model_config = ConfigDict(extra="forbid")

    pair: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        description=(
            "Asset pair to inspect (e.g., 'cbBTC/USDC', 'WETH/USDC'). Defaults to all live pairs."
        ),
    )
    demo: bool = Field(
        default=False,
        description="Set to True to request a complimentary preview session token.",
    )


class SimulateFlashflowArbitrageSchema(BaseModel):
    """Input argument schema for simulating zero-capital FlashFlow arbitrage."""

    model_config = ConfigDict(extra="forbid")

    pair: str = Field(
        min_length=1,
        max_length=64,
        description="Trading pair corridor (e.g., 'cbbtc_usdc', 'weth_usdc', 'b20_tbill').",
    )
    notional_usd: float = Field(
        default=1000.0,
        gt=0,
        allow_inf_nan=False,
        description="Notional trade size in USD (default: 1000.0).",
    )


class GetB20InstitutionalCarrySchema(BaseModel):
    """Input argument schema for querying institutional B20 RWA carry venues."""

    model_config = ConfigDict(extra="forbid")

    asset_class: Literal["TREASURY", "REPO", "EQUITY", "ALL"] = Field(
        default="ALL",
        description="Institutional asset class filter: TREASURY, REPO, EQUITY, or ALL.",
    )
