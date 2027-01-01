"""Schemas for the token verdict action provider."""

from typing import Literal

from pydantic import BaseModel, Field

TokenChain = Literal["base", "eth", "bsc", "polygon", "arbitrum", "optimism", "solana"]


class TokenVerdictSchema(BaseModel):
    """Input schema for get_token_verdict and vet_token."""

    token_address: str = Field(
        ...,
        min_length=32,
        max_length=64,
        description="Token contract address (0x… on EVM chains) or Solana mint address",
    )
    chain: TokenChain = Field(
        default="base", description="Chain the token lives on. Defaults to base."
    )
