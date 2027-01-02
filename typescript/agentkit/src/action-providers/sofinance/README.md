# SoFinance Action Provider

This directory contains the **SoFinanceActionProvider** implementation, which provides read-only actions for inspecting Coinbase tokenized-stock liquidity pools on Base mainnet via the public [SoFinance](https://sofinancelab.xyz) Streamable HTTP MCP endpoint (`https://sofinancelab.xyz/api/mcp`).

No private key, wallet signing, or authentication token is required. Fees not guaranteed.

## Actions

- `list_base_stock_pools`: List Coinbase tokenized-stock pools on Base mainnet (Aerodrome Slipstream and Uniswap v4) with optional ticker and minimum TVL filters.
- `suggest_range`: Suggest Tight (50%), Standard (80%), and Wide (95%) price ranges for a verified Base stock pool from cached hourly US-session closes over 7d or 30d, or evaluate a custom `priceMin` / `priceMax` range.

## Usage

```typescript
import { AgentKit, sofinanceActionProvider } from "@coinbase/agentkit";

const agentKit = await AgentKit.from({
  walletProvider,
  actionProviders: [sofinanceActionProvider()],
});
```

## Directory Structure

```
sofinance/
├── constants.ts                     # Endpoint and header constants
├── index.ts                         # Package exports
├── README.md                        # Documentation
├── schemas.ts                       # Zod input schemas
├── sofinanceActionProvider.ts       # Main action provider implementation
└── sofinanceActionProvider.test.ts  # Unit tests
```
