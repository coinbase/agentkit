# Fodda Action Provider

This Action Provider enables Coinbase AgentKit agents to discover and query expert-curated market intelligence, trend graphs, research reports, and Human Agents from the [Fodda Context Layer](https://fodda.ai).

Paid endpoints are resolved autonomously via the standard **x402 protocol (v1/v2, EIP-3009)** on **Base Mainnet** using `@x402/fetch` with enforced USDC spend caps, or via an optional Fodda API key.

## Actions

- `list_fodda_graphs`: Lists available curated knowledge graphs on Fodda (free, unauthenticated).
- `search_fodda`: Searches Fodda domain trend graphs, industry reports, or a specific graph slug.
- `consult_fodda_expert`: Consults a Fodda Human Agent grounded in their curated research graph.

## Usage

```typescript
import { AgentKit } from "@coinbase/agentkit";
import { foddaActionProvider } from "@coinbase/agentkit";

const agentKit = await AgentKit.from({
  walletProvider,
  actionProviders: [
    foddaActionProvider({
      maxPaymentUsdc: 0.1, // Optional USDC spend cap per request (default: 0.1)
      // apiKey: process.env.FODDA_API_KEY, // Optional: use API key instead of x402
    }),
  ],
});
```

> **Note:** `https://api.fodda.ai` also supports AgentKit's built-in `x402ActionProvider` out of the box if you prefer generic x402 HTTP requests.
