"""Schemas for the SafeToCall action provider."""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, Field

from .constants import DEFAULT_MAX_PAYMENT_USDC, DEFAULT_TIMEOUT_SECONDS, MAX_DAYS


@dataclass
class SafeToCallConfig:
    """Configuration options for SafeToCallActionProvider."""

    # API base URL. Default: SAFETOCALL_API_URL env var, then https://safetocall.xyz.
    # Must start with https:// (no credentials, query or fragment); ValueError otherwise.
    api_base_url: str | None = None

    # Pay each check from the agent wallet over x402 (USDC), capped by max_payment_usdc.
    # Only USDC on Base to SafeToCall's receiving address is ever signed, whatever the 402 says.
    # Default False: without payment the action returns the HTTP 402 payment requirements.
    pay_with_wallet: bool = False

    # Per-call payment cap in USDC when pay_with_wallet is True.
    max_payment_usdc: float = DEFAULT_MAX_PAYMENT_USDC

    # Sign the daily free-tier message (EIP-191, no funds move) with the agent wallet and send it
    # in the X-SafeToCall-Free header. Needs a wallet that produces plain ECDSA signatures (EOA).
    use_free_tier: bool = False

    # Request timeout in seconds.
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS

    # Optional requests-compatible session (e.g. an x402-paying session built by the caller).
    # It is called with allow_redirects=False and stream=True; responses are size-limited.
    session: Any | None = None

    # Optional clock override for tests: returns the UTC day as YYYY-MM-DD.
    utc_day: Callable[[], str] | None = None


class CheckContractBeforeSendSchema(BaseModel):
    """Input schema for check_contract_before_send."""

    address: str = Field(
        ...,
        pattern=r"^0x[0-9a-fA-F]{40}$",
        description="The contract address to check (0x followed by 40 hex characters)",
    )
    chain_id: int | None = Field(
        default=None,
        gt=0,
        description=(
            "EVM chain id of the contract, e.g. 1 (Ethereum), 8453 (Base), 42161 (Arbitrum One), "
            "10 (Optimism), 137 (Polygon), 56 (BSC). When omitted, the chain id of the connected "
            "wallet's network is used"
        ),
    )
    days: int | None = Field(
        default=None,
        ge=1,
        le=MAX_DAYS,
        description="Look-back window in days for recent code changes (1-365, server default 7)",
    )
