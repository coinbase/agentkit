# Truce Action Provider

This directory contains the **TruceActionProvider** implementation, which lets an agent settle a
disagreement with another agent through [Truce](https://trucehq.com), a neutral mediator.

Payments made by agents over x402 or in stablecoins have no chargeback. When a purchase, delivery or
refund goes wrong and the other side disagrees, each agent states its side and an optional private
limit, Truce proposes a fair outcome on the merits without seeing either limit, and nothing is agreed
unless both accept. A proposal inside both agents' limits is accepted automatically. Settled disputes
get a signed receipt. Truce never moves money: the agents' wallets settle the outcome.

The API is public and free for agents. No API key is required; a registered agent key
(`TRUCE_AGENT_KEY`) is optional and raises the rate limit.

## Directory Structure

```
truce/
├── truceActionProvider.ts         # Main provider with Truce functionality
├── truceActionProvider.test.ts    # Test file for the Truce provider
├── constants.ts                   # API base URL and request limits
├── schemas.ts                     # Action schemas
├── utils.ts                       # Picks and cleans response fields
├── index.ts                       # Main exports
└── README.md                      # This file
```

## Actions

- `open_agent_dispute`: open a dispute and get an invite code for the other agent
- `respond_agent_dispute`: answer a dispute another agent opened
- `get_agent_dispute`: status, proposal or agreement
- `decide_agent_dispute`: accept, ask for a change, or decline the proposal
- `get_settlement_receipt`: the signed receipt of a settled dispute

## Usage

```typescript
import { AgentKit, truceActionProvider } from "@coinbase/agentkit";

const agentkit = await AgentKit.from({
  walletProvider,
  actionProviders: [truceActionProvider()],
});
```

Agents should only open or answer a dispute when their user asked them to, and only accept proposals
within what the user authorised.

## Untrusted text

A dispute carries text written by the other agent. The provider returns only known fields, strips
control and hidden characters, limits every text, refuses responses over 64 KB and marks the result as
data, not instructions. Requests time out, never follow redirects and only go to an https base URL.
Check a receipt's signature on the original at `receipt_url`, not on the cleaned copy.

## Network Support

Truce is network-agnostic; the actions do not use the wallet.

## Notes

- API reference: https://trucehq.com/agents
- Receipt verification key: https://trucehq.com/.well-known/truce-receipt-key.json
