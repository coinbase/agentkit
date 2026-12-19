"""ChainGuard action provider — pre-signing EVM security, quant risk & deterministic compute via x402."""

from __future__ import annotations

import json
import math
from typing import Any

import requests
from x402 import x402ClientSync
from x402.http.clients.requests import x402_requests
from x402.mechanisms.evm import EthAccountSigner
from x402.mechanisms.evm.exact.register import register_exact_evm_client

from ...network import Network
from ...wallet_providers.evm_wallet_provider import EvmWalletProvider
from ..action_decorator import create_action
from ..action_provider import ActionProvider
from .schemas import (
    ChainGuardConfig,
    CleanExtractSchema,
    ContractIntelSchema,
    DecodeCalldataSchema,
    GasPricesSchema,
    PreflightSimulateSchema,
    QuantVolSchema,
    SandboxEvalSchema,
    TokenAuditSchema,
)

SUPPORTED_NETWORKS = ("base-mainnet",)
BASE_MAINNET_IDENTIFIERS = ("base", "eip155:8453")


class ChainGuardActionProvider(ActionProvider[EvmWalletProvider]):
    """Provides pre-signing EVM security checks, quant risk quantiles, and deterministic compute via ChainGuard x402.

    Free actions (`decode_calldata`, `get_gas_prices`) require no payment.
    Paid actions settle automatically in USDC on Base mainnet via the x402 v2 protocol
    using the agent's own self-custody wallet, capped by `max_payment_usdc`.
    """

    def __init__(self, config: ChainGuardConfig | None = None) -> None:
        super().__init__("chainguard", [])
        self._config = config or ChainGuardConfig()
        self._base_url = self._config.base_url.rstrip("/")

    def supports_network(self, network: Network) -> bool:
        """Return True for Base mainnet EVM networks where x402 USDC settlement is active."""
        return network.protocol_family == "evm" and network.network_id in SUPPORTED_NETWORKS

    def _create_x402_session(self, wallet_provider: EvmWalletProvider) -> requests.Session:
        max_payment = self._config.max_payment_usdc
        if not math.isfinite(max_payment) or max_payment < 0:
            raise ValueError(f"Invalid max_payment_usdc: {max_payment!r}")

        client = x402ClientSync()
        client.set_spend_controls({"max_amount_per_payment": max_payment})

        def _base_only_policy(_version: int, requirements: list[Any]) -> list[Any]:
            return [r for r in requirements if getattr(r, "network", None) in BASE_MAINNET_IDENTIFIERS]

        client.register_policy(_base_only_policy)
        signer = wallet_provider.to_signer()
        register_exact_evm_client(client, EthAccountSigner(signer))
        return x402_requests(client)

    def _request_free(self, method: str, path: str, params: dict[str, Any] | None = None) -> str:
        try:
            resp = requests.request(
                method=method,
                url=f"{self._base_url}{path}",
                params=params,
                timeout=self._config.timeout_seconds,
            )
            if not resp.ok:
                return json.dumps({"success": False, "status": resp.status_code, "error": resp.text[:500]})
            return json.dumps({"success": True, "data": resp.json()})
        except Exception as exc:
            return json.dumps({"success": False, "error": str(exc)})

    def _request_x402(
        self,
        wallet_provider: EvmWalletProvider,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
    ) -> str:
        try:
            session = self._create_x402_session(wallet_provider)
            resp = session.request(
                method=method,
                url=f"{self._base_url}{path}",
                params=params,
                json=json_body,
                timeout=self._config.timeout_seconds,
                allow_redirects=False,
            )
            if not resp.ok:
                return json.dumps({"success": False, "status": resp.status_code, "error": resp.text[:500]})
            return json.dumps({"success": True, "data": resp.json()})
        except Exception as exc:
            return json.dumps({"success": False, "error": str(exc)})

    @create_action(
        name="decode_calldata",
        description=(
            "FREE: Decode raw EVM transaction calldata (4-byte selector, ERC-20/Uniswap/Permit2 arguments, "
            "and unlimited approval trap detection). Call before signing unknown calldata."
        ),
        schema=DecodeCalldataSchema,
    )
    def decode_calldata(self, args: dict[str, Any]) -> str:
        validated = DecodeCalldataSchema(**args)
        params: dict[str, Any] = {"data": validated.data}
        if validated.to:
            params["to"] = validated.to
        return self._request_free("GET", "/v1/free/decode", params=params)

    @create_action(
        name="get_gas_prices",
        description=(
            "FREE: Fetch live gas prices (gwei + estimated USD cost for native transfer and DEX swap) "
            "across Base, Ethereum, Arbitrum, Optimism, Polygon, and Avalanche."
        ),
        schema=GasPricesSchema,
    )
    def get_gas_prices(self, args: dict[str, Any]) -> str:
        GasPricesSchema(**args)
        return self._request_free("GET", "/v1/free/gas")

    @create_action(
        name="preflight_simulate",
        description=(
            "Pre-signing EVM transaction firewall ($0.005 USDC on Base via x402). Simulates a transaction "
            "across 6 EVM chains and returns SAFE/WARN/BLOCK verdict, decoded revert reason, estimated gas USD, "
            "unlimited ERC-20 approval traps, EOA spender warnings, proxy & SELFDESTRUCT opcode checks."
        ),
        schema=PreflightSimulateSchema,
    )
    def preflight_simulate(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        validated = PreflightSimulateSchema(**args)
        body = {
            "chain": validated.chain,
            "from": validated.from_address,
            "to": validated.to,
            "data": validated.data,
            "value": validated.value,
        }
        return self._request_x402(wallet_provider, "POST", "/v1/preflight", json_body=body)

    @create_action(
        name="token_audit",
        description=(
            "Deep ERC-20 honeypot and safety audit across 6 EVM chains ($0.010 USDC on Base via x402). "
            "Checks buy/sell taxes, honeypot risk, hidden owner, proxy slots (EIP-1967/UUPS/ZeppelinOS), "
            "mint/blacklist selectors, and live DEX liquidity."
        ),
        schema=TokenAuditSchema,
    )
    def token_audit(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        validated = TokenAuditSchema(**args)
        return self._request_x402(
            wallet_provider,
            "GET",
            "/v1/token-audit",
            params={"chain": validated.chain, "address": validated.address},
        )

    @create_action(
        name="contract_intel",
        description=(
            "Smart contract introspection across 6 EVM chains ($0.015 USDC on Base via x402). Resolves "
            "EIP-1967/UUPS/Beacon/EIP-1167/ZeppelinOS proxies, checks owner/multisig status, Sourcify & "
            "Blockscout source verification, bytecode opcodes, and centralization flags."
        ),
        schema=ContractIntelSchema,
    )
    def contract_intel(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        validated = ContractIntelSchema(**args)
        return self._request_x402(
            wallet_provider,
            "GET",
            "/v1/contract-intel",
            params={"chain": validated.chain, "address": validated.address},
        )

    @create_action(
        name="quant_volatility_forecast",
        description=(
            "Multi-horizon probabilistic volatility and price quantile forecast ($0.010 USDC on Base via x402). "
            "Returns p05..p95 price quantiles, annualized vol, VaR/CVaR, and market regime for BTC, ETH, SOL, "
            "AVAX, LINK, ARB, OP, POL, DOGE, XRP over 1h/4h/12h/24h horizons."
        ),
        schema=QuantVolSchema,
    )
    def quant_volatility_forecast(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        validated = QuantVolSchema(**args)
        return self._request_x402(
            wallet_provider,
            "GET",
            "/v1/quant-vol",
            params={"asset": validated.asset, "horizon": validated.horizon},
        )

    @create_action(
        name="clean_extract",
        description=(
            "Deterministic anti-SSRF URL/HTML/JSON/CSV to Markdown extractor ($0.005 USDC on Base via x402). "
            "Returns clean LLM-ready Markdown, headings, parsed tables, links, and SHA-256 content hash."
        ),
        schema=CleanExtractSchema,
    )
    def clean_extract(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        validated = CleanExtractSchema(**args)
        body: dict[str, Any] = {
            "max_chars": validated.max_chars,
            "include_links": validated.include_links,
            "include_tables": validated.include_tables,
        }
        if validated.url:
            body["url"] = validated.url
        if validated.html:
            body["html"] = validated.html
        return self._request_x402(wallet_provider, "POST", "/v1/clean-extract", json_body=body)

    @create_action(
        name="sandbox_eval",
        description=(
            "Isolated Python 3 math & data sandbox ($0.004 USDC on Base via x402). Evaluates exact arithmetic, "
            "statistics, Decimal finance, JSON, and regex under strict AST allowlist and CPU/RAM limits."
        ),
        schema=SandboxEvalSchema,
    )
    def sandbox_eval(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        validated = SandboxEvalSchema(**args)
        body = {
            "code": validated.code,
            "inputs": validated.inputs,
            "timeout_ms": validated.timeout_ms,
        }
        return self._request_x402(wallet_provider, "POST", "/v1/sandbox-eval", json_body=body)


def chainguard_action_provider(config: ChainGuardConfig | None = None) -> ChainGuardActionProvider:
    """Create a new ChainGuardActionProvider instance."""
    return ChainGuardActionProvider(config=config)
