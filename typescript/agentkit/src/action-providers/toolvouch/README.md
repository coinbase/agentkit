# ToolVouch Action Provider

This directory contains the **ToolVouchActionProvider**. It gives agents verified paid x402 APIs:
it finds tools that work, routes data tasks through them with failover, and checks Base tokens
before trading.

## Directory Structure

```
toolvouch/
├── toolvouchActionProvider.ts         # Main provider with ToolVouch / TokenVouch actions
├── toolvouchActionProvider.test.ts    # Test file for ToolVouch provider
├── schemas.ts                         # Action schemas and configuration
├── index.ts                           # Main exports
└── README.md                          # This file
```

## Actions

- `find_verified_x402_tools` (free): best currently-working paid x402 tools for a task. Tools are
  ranked by ToolVouch's live uptime checks (every endpoint with paying customers, every 6 hours),
  paid quality checks and real demand.
- `route_x402_task` (paid): runs a data task (web search, weather, page-to-markdown, prices, news)
  through the best verified tool. ToolVouch sells a $0.001 routing plan; the agent's wallet then
  pays the chosen tool directly (ToolVouch never holds the funds), and fails over to the next tool
  if the answer is empty or broken. It refuses to pay more than the planned price or to a
  different wallet.
- `check_base_token_safety` (paid, $0.005): TokenVouch simulates buying and selling a Base token on
  the deepest Uniswap V2/V3 pool (inside `eth_call`, so nothing is spent). It catches honeypots,
  measures buy and sell taxes, and flags mint/blacklist/pause powers, upgradeable proxies and thin
  liquidity.

## Network Support

Base mainnet (`base-mainnet`). Payments are USDC on Base via x402.

## Configuration

```typescript
import { toolvouchActionProvider } from "@coinbase/agentkit";

const provider = toolvouchActionProvider({
  maxPaymentUsdc: 0.05, // never sign a single payment above this (default 0.05)
});
```

`TOOLVOUCH_MAX_PAYMENT_USDC` can be used instead of `maxPaymentUsdc`. The provider refuses to sign
any payment that is not USDC on Base or that exceeds the cap.

## Notes

- No API keys are required.
- ToolVouch and TokenVouch calls that fail are not settled. A routed API that takes payment and
  returns a broken answer keeps the payment; ToolVouch ranks APIs on exactly that record.
- Docs: https://toolvouch.tbyuh88.workers.dev/developers
