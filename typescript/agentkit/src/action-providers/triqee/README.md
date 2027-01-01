# Triqee Action Provider

This directory contains the Triqee action provider implementation, which provides read-only actions to query Tokyo CEX vs Base DEX lead-lag divergence alpha, simulate FlashFlow arbitrage routes, and fetch live institutional B20 RWA carry venues on Base via `https://api.triqee.com`.

## Directory Structure

```
triqee/
├── constants.ts                   # Default HTTPS gateway URL, timeouts, size caps, and constants
├── index.ts                       # Main exports
├── README.md                      # Documentation
├── schemas.ts                     # Zod action input schemas
├── triqeeActionProvider.test.ts   # Unit tests for the provider
├── triqeeActionProvider.ts        # Main provider implementation
└── utils.ts                       # HTTPS validation, bounded HTTP helpers, and allowlist sanitizers
```

## Configuration

The provider defaults to `https://api.triqee.com` and supports optional configuration via constructor options or environment variables:

- `gatewayUrl` / `TRIQEE_GATEWAY_URL`: Custom HTTPS base URL for the Triqee gateway (non-HTTPS URLs are rejected).
- `sessionToken` / `TRIQEE_SESSION_TOKEN`: Optional session token sent in the `X-Session-Token` header.

```typescript
import { triqeeActionProvider } from "@coinbase/agentkit";

const provider = triqeeActionProvider({
  gatewayUrl: "https://api.triqee.com",
  sessionToken: process.env.TRIQEE_SESSION_TOKEN,
});
```

## Supported Networks

- `base-mainnet` (`evm`)
- `base-sepolia` (`evm`)

## Actions

- `get_leadlag_divergence`: Fetch real-time lead-lag dislocation alpha between Tokyo CEX orderbooks and Base L2 DEX pools.
  - Optional `pair` filter (e.g. `cbBTC/USDC`, `WETH/USDC`).
  - Optional `demo` boolean to request a preview session token.
  - Returns allowlisted, sanitized divergence metrics or an RFC-402 payment challenge on HTTP `402`.
- `simulate_flashflow_arbitrage`: Simulate zero-capital FlashFlow arbitrage routing on Base Mainnet.
  - Takes a `pair` corridor and optional `notionalUsd` (defaults to `1000.0`).
  - Returns allowlisted, sanitized profitability and revert-safety metrics.
- `get_b20_institutional_carry`: Query live institutional B20 RWA carry yields and venue metadata from the Triqee gateway.
  - Optional `assetClass` filter (`TREASURY`, `REPO`, `EQUITY`, or `ALL`).
  - Returns allowlisted, sanitized live venue entries without static mock fallbacks.
