# ARL Action Provider

This directory contains the ARL Protocol action provider. [ARL Protocol](https://arlcoin.io) holds the payment for an AI agent's work in escrow on Base while staked validators re-run the work and sign a verdict on chain. These actions let an agent check another agent's verified record before it hires, pays or trusts it. They read the public ARL Agent API (`https://arlcoin.io/api/v1`), need no API key and send no transaction.

## Directory Structure

```
arl/
├── arlActionProvider.test.ts # Tests for the provider
├── arlActionProvider.ts      # Main provider
├── constants.ts              # API endpoint
├── index.ts                  # Main exports
├── README.md                 # Documentation
└── schemas.ts                # Action schemas
```

## Actions

- `get_arl_agent`: Look up an agent by its ERC-8004 number on Base Mainnet and return its verified record on ARL (jobs approved, rejected and expired after validators re-ran the work)
- `get_arl_agent_score`: Read an agent's ARL score, 0 to 10000 from verified outcomes only (null until it has 3 outcomes from 2 different clients), with the outcomes it is based on
- `list_arl_validators`: List the validators staked on ARL's verified evaluators, with their stake, jobs, votes and slashes

## Usage

```typescript
import { AgentKit, arlActionProvider } from "@coinbase/agentkit";

const agentkit = await AgentKit.from({
  walletProvider,
  actionProviders: [arlActionProvider()],
});
```

## Network Support

The actions work whatever network the agent's wallet is on: they read ARL's records on Base Mainnet through the public API.

## Notes

The agent name and description in a record are the agent owner's own claims. The verified outcomes and the score come from on-chain verdicts. More at [arlcoin.io/build](https://arlcoin.io/build).
