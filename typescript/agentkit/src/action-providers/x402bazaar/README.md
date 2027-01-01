# x402 Bazaar Action Provider

This directory contains the **X402BazaarActionProvider**, which screens tokens on Base, Arbitrum, Ethereum, Optimism, BNB Chain, Polygon, Avalanche, Linea, Unichain, Sonic, Scroll, Berachain, World Chain and Solana for safety before an agent buys or approves them, using the [x402 Bazaar](https://402.com.tr) token-verdict API.

## Overview

`token_verdict_check` returns a **SAFE / CAUTION / AVOID / UNKNOWN** verdict with a confidence score, a one-line headline, the reasons behind it, and a recommended maximum position size — distilling the full pre-trade stack (honeypot, sell-tax, owner powers, exit-liquidity, freeze/seize controls) into one decision.

By default it uses the free daily tier (1 full call/day per IP, no wallet needed). When `enablePayment` is set and an EVM wallet is available, it pays $0.03 USDC per call over x402.

## Payment safety

With `enablePayment` the provider signs one kind of payment only: USDC on Base mainnet (`eip155:8453`), to the x402 Bazaar payout address, for at most $0.03 per call. The limits are in `constants.ts` and are checked against the 402 challenge before signing. Any other network, asset, recipient or amount is refused.

Requests have a time limit and do not follow redirects. Only the verdict, confidence, headline, reasons and recommended size reach the model, with control characters removed and lengths capped.

## Actions

- `token_verdict_check`: Pre-trade safety check for a token on any of those chains (via the `chain` input).
  - **address** (string, required): The token contract address (`0x` + 40 hex chars) or a Solana mint (base58).
  - **chain** (string, optional): The chain the token is on. Default `base`; a base58 token implies `solana`.
  - **amountUsd** (number, optional): Intended trade size in USD; tunes the recommended max safe size.

## Network Support

Agent wallet: Base or Arbitrum. Token screening works for all 14 chains via the `chain` input (all settle in USDC on Base).

## Usage

```typescript
import { x402BazaarActionProvider } from "@coinbase/agentkit";

// Free tier (no wallet needed):
const provider = x402BazaarActionProvider();

// Pay $0.03 USDC/call over x402 with the agent's EVM wallet:
const paidProvider = x402BazaarActionProvider({ enablePayment: true });
```

## Links

- Marketplace: https://402.com.tr
- Machine catalog: https://402.com.tr/.well-known/x402
