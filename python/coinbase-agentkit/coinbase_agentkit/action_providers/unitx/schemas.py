"""Schemas for UnitX action provider."""

from pydantic import BaseModel, Field


class VerifyPythonStrategySchema(BaseModel):
    """Input schema for UnitX 3-stage 15bps Python strategy verification."""

    code: str = Field(
        ...,
        description="Pure-compute Python strategy module defining def on_tick(ctx) -> list[Intent]",
    )
    symbols: list[str] = Field(
        default_factory=lambda: ["BTC"],
        description="Target symbols to test against (defaults to ['BTC'])",
    )
    timeframe: str = Field(
        default="4h",
        description="Candle timeframe to replay: 1h, 4h, or 1d (defaults to 4h)",
    )
    fee_bps: float = Field(
        default=15.0,
        ge=15.0,
        description="One-way trading friction in basis points (minimum 15.0)",
    )


class AuditWalletForensicsSchema(BaseModel):
    """Input schema for public 0x Hyperliquid wallet PnL and fee-drag audit."""

    wallet_address: str = Field(
        ...,
        description="Public 0x-prefixed EVM / Hyperliquid wallet address to inspect",
    )


class ProveBaseStockPortfolioSchema(BaseModel):
    """Input schema for Base Mainnet 0bps programmable US stock portfolio proofs."""

    symbols: list[str] = Field(
        default_factory=lambda: ["NVDAc", "TSLAc", "AAPLc"],
        description="Base Mainnet B20 tokenized US stock symbols (e.g. ['NVDAc', 'TSLAc'])",
    )


class ScanPolymarketDislocationsSchema(BaseModel):
    """Input schema for live Polymarket CLOB V2 bundle discrepancy scanning."""

    limit: int = Field(
        default=5,
        ge=1,
        le=10,
        description="Maximum number of dislocation candidates to return (1-10)",
    )
