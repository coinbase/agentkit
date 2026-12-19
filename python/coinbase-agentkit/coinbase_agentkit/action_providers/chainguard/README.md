# ChainGuard Action Provider

This directory contains the **ChainGuardActionProvider**, integrating [ChainGuard](https://api.trychartpulse.com/llms.txt) (ERC-8004 Base Agent `#1238533`) into AgentKit for pre-signing EVM transaction safety, ERC-20 honeypot/proxy audits, multi-horizon crypto volatility quantiles, and deterministic compute.

## Overview

- **Zero API keys, zero accounts:** Free endpoints require no authentication; paid endpoints settle automatically via the **x402 v2** protocol in USDC on Base mainnet (`eip155:8453`) directly from the agent's wallet.
- **Built-in spend guard:** Enforces `max_payment_usdc` (default `$0.05` per call) and restricts payment authorization strictly to Base mainnet (`eip155:8453`).

## Setup

```python
from coinbase_agentkit import AgentKit, AgentKitConfig, chainguard_action_provider
from coinbase_agentkit.action_providers.chainguard import ChainGuardConfig

agentkit = AgentKit(
    AgentKitConfig(
        wallet_provider=wallet_provider,
        action_providers=[
            chainguard_action_provider(
                ChainGuardConfig(max_payment_usdc=0.05)
            )
        ],
    )
)
```

## Actions

| Action | Cost (Base USDC) | Description |
|---|---|---|
| `decode_calldata` | **FREE** | Decode EVM calldata selectors, arguments & unlimited approval flags |
| `get_gas_prices` | **FREE** | Live gas prices (gwei + USD transfer/swap fees) across 6 EVM chains |
| `preflight_simulate` | `$0.005` | Pre-signing EVM simulation (`SAFE`/`WARN`/`BLOCK`, revert decode, gas USD, traps) |
| `token_audit` | `$0.010` | Deep ERC-20 honeypot, tax, bytecode, proxy & DEX liquidity audit |
| `contract_intel` | `$0.015` | Proxy resolution (EIP-1967/UUPS/Beacon/EIP-1167/ZeppelinOS), owner & verification |
| `quant_volatility_forecast` | `$0.010` | Multi-horizon volatility & `p05..p95` price quantiles (`1h..24h`, VaR/CVaR, regime) |
| `clean_extract` | `$0.005` | Anti-SSRF URL/HTML/JSON/CSV to clean Markdown, tables & SHA-256 |
| `sandbox_eval` | `$0.004` | Isolated AST+RLIMIT Python 3 math & data sandbox |

## Network Support

- **Base Mainnet (`base-mainnet`, `eip155:8453`)** — x402 USDC settlement.
- Multi-chain EVM analysis (`base`, `ethereum`, `arbitrum`, `optimism`, `polygon`, `avalanche`) is supported in request parameters while paying on Base.
