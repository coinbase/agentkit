"""Pydantic schemas for the ChainGuard action provider."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

EvmChain = Literal["base", "ethereum", "arbitrum", "optimism", "polygon", "avalanche"]
QuantAsset = Literal["BTC", "ETH", "SOL", "AVAX", "LINK", "ARB", "OP", "POL", "DOGE", "XRP"]
QuantHorizon = Literal["1h", "4h", "12h", "24h"]


class ChainGuardConfig(BaseModel):
    """Configuration for ChainGuardActionProvider."""

    base_url: str = Field(
        default="https://api.trychartpulse.com",
        description="Base URL of the ChainGuard x402 API",
    )
    max_payment_usdc: float = Field(
        default=0.05,
        ge=0.0,
        le=1.0,
        description="Maximum USDC amount allowed per single x402 request (safety cap)",
    )
    timeout_seconds: float = Field(
        default=30.0,
        gt=0.0,
        le=120.0,
        description="HTTP timeout in seconds",
    )


class DecodeCalldataSchema(BaseModel):
    """Input schema for free EVM calldata decoding."""

    data: str = Field(..., description="Hex-encoded EVM calldata (0x...)")
    to: str | None = Field(default=None, description="Optional target contract address (0x...)")


class GasPricesSchema(BaseModel):
    """Input schema for free multi-chain EVM gas prices."""

    pass


class PreflightSimulateSchema(BaseModel):
    """Input schema for pre-signing EVM transaction simulation ($0.005 USDC via x402)."""

    chain: EvmChain = Field(default="base", description="Target EVM chain")
    from_address: str = Field(..., description="Sender wallet 0x address")
    to: str = Field(..., description="Destination contract or EOA 0x address")
    data: str = Field(default="0x", description="Hex-encoded transaction calldata")
    value: str = Field(default="0x0", description="Hex-encoded wei value (e.g. '0x0')")


class TokenAuditSchema(BaseModel):
    """Input schema for deep ERC-20 honeypot & security audit ($0.010 USDC via x402)."""

    chain: EvmChain = Field(default="base", description="EVM chain hosting the token")
    address: str = Field(..., description="ERC-20 token contract 0x address")


class ContractIntelSchema(BaseModel):
    """Input schema for smart contract proxy & centralization analysis ($0.015 USDC via x402)."""

    chain: EvmChain = Field(default="base", description="EVM chain hosting the contract")
    address: str = Field(..., description="Smart contract 0x address")


class QuantVolSchema(BaseModel):
    """Input schema for probabilistic volatility & price quantiles ($0.010 USDC via x402)."""

    asset: QuantAsset = Field(default="BTC", description="Crypto asset ticker")
    horizon: QuantHorizon = Field(default="24h", description="Forecast horizon (1h, 4h, 12h, 24h)")


class CleanExtractSchema(BaseModel):
    """Input schema for deterministic URL/HTML to Markdown extraction ($0.005 USDC via x402)."""

    url: str | None = Field(default=None, description="Public http/https URL to fetch and extract")
    html: str | None = Field(default=None, description="Optional raw HTML to clean directly")
    max_chars: int = Field(default=20000, ge=500, le=60000, description="Max Markdown characters")
    include_links: bool = Field(default=True, description="Include extracted hyperlinks")
    include_tables: bool = Field(default=True, description="Include parsed HTML tables")


class SandboxEvalSchema(BaseModel):
    """Input schema for isolated Python math & data evaluation ($0.004 USDC via x402)."""

    code: str = Field(
        ...,
        description="Python snippet using math/statistics/Decimal/json/re/datetime (assign `result` or end with expression)",
    )
    inputs: dict[str, Any] = Field(
        default_factory=dict,
        description="Optional JSON object exposed inside the sandbox as `inputs`",
    )
    timeout_ms: int = Field(default=1500, ge=100, le=2000, description="Execution timeout in ms")
