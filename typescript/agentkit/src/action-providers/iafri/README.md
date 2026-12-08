# iAfri Action Provider

This provider integrates flagship [iAfri x402 APIs](https://x402.iafri.com) into AgentKit, enabling autonomous agents to run pre-transaction security screening, live US Treasury OFAC SDN compliance checks, Base mainnet DEX swap quotes, and cross-venue perpetual futures funding arbitrage scans via the [x402 payment protocol](https://www.x402.org/) with **zero additional dependencies**.

## Overview

All actions settle automatically in USDC on Base mainnet or Solana mainnet using AgentKit's built-in `@x402/fetch`, `@x402/evm`, and `@x402/svm` packages, with per-request spend controls enabled by default (`maxPaymentUsdc: 0.05`).

## Setup

No API keys or account registration required:

```typescript
import { AgentKit, iafriActionProvider } from "@coinbase/agentkit";

const agentkit = await AgentKit.from({
  walletProvider,
  actionProviders: [
    iafriActionProvider({
      maxPaymentUsdc: 0.05, // optional safety cap per call (default: 0.05 USDC)
    }),
  ],
});
```

## Actions

| Action | Endpoint | Price (USDC) | Description |
|--------|----------|--------------|-------------|
| `iafri_tx_guard` | `GET /x402/tx-guard` | `$0.002` | Pre-transaction security gate evaluating recipient address, token, USD value, and EVM chain |
| `iafri_ofac_screen` | `GET /x402/ofac-screen` | `$0.001` | Live US Treasury OFAC SDN sanctions screening for wallet addresses and entity/person names |
| `iafri_base_swap_quote` | `GET /x402/base-swap-quote` | `$0.001` | Live Base mainnet DEX swap quote via KyberSwap Aggregator (Velora fallback) |
| `iafri_perp_funding_arb` | `GET /x402/perp-funding-arb` | `$0.002` | Cross-venue perpetual futures funding arbitrage scanner (Hyperliquid, Binance, Bybit, dYdX) |

## Network Support

Supports `base-mainnet` (EVM) and `solana-mainnet` (SVM) wallets for x402 v2 USDC micropayments.
