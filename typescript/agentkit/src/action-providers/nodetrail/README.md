# Nodetrail Action Provider

This directory contains the Nodetrail action provider implementation, which provides actions for the Nodetrail paid x402 API (x402 v2, USDC on Base or Solana): paid token, wallet and pre-trade checks for agents.

Payment: each action calls a Nodetrail route, which answers HTTP 402 with a `PAYMENT-REQUIRED` quote. The amount and the pay-to address are read from the quote at runtime, never hardcoded. The caller supplies signing through the `NodetrailClient` (a signer backed by an x402 client library such as `@x402/fetch` 2.x, or a pre-wrapped fetch). The provider never stores a key and never holds funds.

## Directory Structure

```
nodetrail/
├── actions.ts                      # Action table and dispatch
├── client.ts                       # x402 v2 client (402 quote handling, signer callback, retry)
├── index.ts                        # Main exports
├── nodetrailActionProvider.test.ts # Tests for the provider
├── nodetrailActionProvider.ts      # Main provider with the Nodetrail actions
├── README.md                       # Documentation
├── routes.ts                       # Route table (paths and display prices)
└── schemas.ts                      # Nodetrail action schemas
```

## Actions

Default behavior: before any swap, call `nodetrail_pre_trade` (or `nodetrail_trio_scan`) first.

- `nodetrail_pre_trade`: Pre-trade check ($0.05) — token scan + firewall + payee check in one payment. Run this before any swap.
- `nodetrail_firewall`: Firewall check ($0.03) — token facts, metadata firewall result, drift baseline.
- `nodetrail_trio_scan`: Trio scan ($0.05) — token + wallet + deep scan in one payment.
- `nodetrail_token_scan`: Token scan ($0.01).
- `nodetrail_wallet_scan`: Wallet scan ($0.02).
- `nodetrail_dev_scan`: Dev scan ($0.03) — deep scan with deployer history.
- `nodetrail_drift_check`: Drift check ($0.01) — compares an earlier scan with a fresh scan, using a `baseline_hash` from an earlier firewall or drift result.
- `nodetrail_fee_trail`: Fee-trail ($0.05) — creator fee trail for a Solana launchpad coin or creator wallet.
- `nodetrail_launch_block`: Launch-block ($0.02) — creation-slot buyers and supply for a Solana launchpad coin.
- `nodetrail_payee_check`: Payee-check ($0.02, $0.03 with the `token` parameter set) — facts about a receiving address before you pay it.
- `nodetrail_info`: Info (no charge) — prices, networks and status.
- `nodetrail_swap_preflight`: Swap preflight ($0.05) — runs the pre-trade check first, then returns a link to finish on nodetrail.io. Preflight check plus a link only. It never signs a transaction and never submits a trade.

Prices are per delivered call, in USDC via x402. The amount charged is the amount in the 402 quote for that call. Route inputs and outputs: https://nodetrail.io/llms.txt

## Usage

```typescript
import { AgentKit, NodetrailClient, nodetrailActionProvider } from "@coinbase/agentkit";

const agentKit = await AgentKit.from({
  walletProvider,
  actionProviders: [
    nodetrailActionProvider(
      new NodetrailClient({
        // signer backed by your x402 client, or a pre-wrapped fetch:
        // fetchImpl: paidFetch,
      }),
    ),
  ],
});
```

Information only. Not investment advice.

Support: support@nodetrail.io
