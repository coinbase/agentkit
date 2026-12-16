# Timotheia action provider for Coinbase AgentKit

Agent-to-agent settlement with conditions (arbiter, veto window, milestones, quorum) for AgentKit agents on Base, Robinhood Chain, Arc and Elysium. Non-custodial: the funds sit in a Timotheia contract. Protocol fee 0%, network gas only.

Actions: `preview_deal`, `settle`, `confirm`, `status`, `check_agent`.

Defaults the integrator gets without doing anything:
- `settle` needs the token that `preview_deal` returns for exactly the same parameters, so the agent has to show the exact terms before money moves. The token orders the steps; it is not proof that a human said yes.
- per-deal limit 100 USD and a rolling 24 h limit of 500 USD. Change them in the constructor: `timotheiaActionProvider({ perDealMaxUsd: 25, perDayMaxUsd: 100 })`, or `null` to turn one off, or `{ requirePreview: false }`.
- The Timotheia SDK (`@timotheia/sdk`) checks every transaction the API returns before your wallet sends it.

Use:
```ts
const agentKit = await AgentKit.from({ walletProvider, actionProviders: [timotheiaActionProvider()] });
```
Needs `@timotheia/sdk` and `zod`. Files: `core.ts` (pure, tested in this repo by `tests/agentkit-core.cjs`), `schemas.ts`, `timotheiaActionProvider.ts`, `timotheiaActionProvider.test.ts` (for the AgentKit repo).
Docs: https://api.timotheia.com/llms.txt, MCP server: https://api.timotheia.com/api/mcp
