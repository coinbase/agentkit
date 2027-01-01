# Killflag Action Provider

This directory contains the **KillflagActionProvider**, which checks a token for honeypot and rug-pull risks before an agent swaps it.

Each check simulates a real buy, transfer and sell of the token at the current block and probes for mint, pause, blacklist, hidden owners, allowance-bypass drainers, upgradeable proxies, taxes and pullable liquidity. It returns **GO**, **HOLD** or **STOP** with the evidence. Supported chains: Base, Ethereum, Polygon, Arbitrum, Optimism and Avalanche.

Checks are paid per call (0.05 USDC) from the agent's own wallet on Base via [x402](https://x402.org). No API key or account is needed. Bad input, or a check that cannot complete, is not charged.

## Directory Structure

```
killflag/
├── killflagActionProvider.ts       # Main provider with the token risk check
├── killflagActionProvider.test.ts  # Tests
├── schemas.ts                      # Input schema and config type
├── constants.ts                    # API URL, chains, default spend cap
├── index.ts                        # Main exports
└── README.md                       # This file
```

## Actions

- `check_token_risk`: check a token before buying or swapping it.
  - `address`: the token contract address
  - `chain`: `base` (default), `eth`, `polygon`, `arb`, `op` or `avax`

Treat `STOP` (`use.block_trade: true`) as a hard block on the trade. `GO` means no kill flag was found at that block; it is not a guarantee or investment advice.

## Configuration

```typescript
import { killflagActionProvider } from "@coinbase/agentkit";

const provider = killflagActionProvider({
  // Most USDC paid for one check. Default 0.1 (or KILLFLAG_MAX_PAYMENT_USDC).
  maxPaymentUsdc: 0.1,
});
```

## Network Support

The wallet must be on **Base mainnet**, because checks are paid in USDC on Base. The token being checked can be on any of the six supported chains.

## Notes

API docs: https://killflag-production.up.railway.app/llms.txt and https://killflag-production.up.railway.app/openapi.json
