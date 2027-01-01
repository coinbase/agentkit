## Julie Security Network Action Provider

This directory contains the Julie Security Network action provider, which gives an agent a pre-trade safety gate backed by [Julie](https://juliesecuritynetwork.com): honeypot and quarantine checks for token contracts across 35 EVM chains plus Solana.

> Disclosure: this provider was contributed by the Julie Security Network team (founder Demetrius James) and calls Julie's public API at juliesecuritynetwork.com.

The provider is read-only and network-agnostic: it takes no wallet, holds no keys, and never pays automatically.

### Pricing and payment behavior (fail-closed)

- Julie allows **10 free checks per UTC day per caller**.
- After that, a check costs **$0.01 via x402 (Base USDC)**; the API answers HTTP 402 with the x402 payment terms.
- These actions **never pay on their own**. On a 402 they return a `payment_required` JSON result containing the x402 terms and **no verdict**, so the agent/operator can decide whether to pay through a separate x402-capable action and retry. A `payment_required` or error result must never be treated as a passed check.
- `quarantine_status` is free.

A quarantine flag means a contract is uncertified / flagged for review — it is not proof of a scam.

## Directory Structure

```
julie/
├── client.ts                      # Zero-import API client (fetch, 402 handling)
├── constants.ts                   # API endpoints and pricing constants
├── index.ts                       # Main exports
├── julieActionProvider.ts         # Main provider with Julie actions
├── julieActionProvider.test.ts    # Tests for the provider (mocked fetch)
├── README.md                      # Documentation
└── schemas.ts                     # Julie action schemas
```

## Actions

- `audit_contract`: Full audit of a token contract
  - Inputs: `contract` (address), `chain` (e.g. `base`, `ethereum`, `bsc`, `solana`; defaults to `base`)
  - Returns Julie's full audit report as JSON
- `check_honeypot`: Focused honeypot check before a buy/swap
  - Same inputs as `audit_contract`
  - Returns the honeypot / verdict fields as JSON (full report available via `audit_contract`)
- `quarantine_status`: Current size of Julie's quarantine registry
  - No inputs; free
  - Returns the quarantine count as JSON

## Usage

```typescript
import { AgentKit, julieActionProvider } from "@coinbase/agentkit";

const agentKit = await AgentKit.from({
  walletProvider,
  actionProviders: [julieActionProvider()],
});
```

Optional configuration (mainly for tests): `julieActionProvider({ baseUrl, fetchFn, timeoutMs })`.

## Examples

### Checking a token before a swap

```
Prompt: Before I swap into 0x… on Base, check if it's a honeypot.

-------------------
{"contract":"0x…","chain":"base","honeypot":false,"verdict":"…","note":"…"}
-------------------
```

### When the free quota is used up

```
-------------------
{"payment_required":true,"status":402,"protocol":"x402","price_usd":"0.01","network":"Base","asset":"USDC", …}
-------------------
```

No audit was performed in that case; pay via an x402-capable action if you choose, then retry.

## Adding New Actions

1. Define your schema in `schemas.ts`
2. Implement the API call in `client.ts` and the action in `julieActionProvider.ts`
3. Add corresponding tests in `julieActionProvider.test.ts`

Note: the provider is network-agnostic — the chain being checked is an action input, not the agent wallet's network.
