# Holosol Action Provider

Provides zero-API-key multi-chain JSON-RPC actions over Solana and 13 EVM chains via x402 v2 ([holosol.xyz](https://holosol.xyz)) plus hosted Solana 37-DEX Streamable HTTP MCP tools via FTL Composer ([ftl.holosol.xyz/mcp](https://ftl.holosol.xyz/mcp)).

## Supported Chains

Solana plus 13 EVM chains: `ethereum`, `base`, `arbitrum`, `optimism`, `polygon`, `avalanche`, `bnb`, `monad`, `hyperevm`, `sei`, `xlayer`, `robinhood`, and `elysium`.

## Actions

- `rpc_request`: Execute a JSON-RPC 2.0 request on Solana or any supported EVM chain with zero API keys (returns the live RPC result on HTTP 200 or the structured x402 v2 payment quote on HTTP 402; supports optional `sessionToken` or `paymentSignature`).
- `get_pricing`: Fetch live dynamic break-even x402 v2 pricing, prepaid USDC API key packs (`https://holosol.xyz/pricing`, 365-day sliding TTL), and supported chains.
- `claim_session`: Claim a confirmed on-chain deposit via `POST /x402/claim` into a reusable multi-chain Zero-SDK session URL (`/s/<token>` and `/s/<token>/evm/<chain>`).
- `ftl_mcp_call`: Call a tool on the hosted FTL Composer MCP server (`https://ftl.holosol.xyz/mcp`) for Solana 37-DEX discovery and atomic intercompose recipes.

## Usage

```typescript
import { AgentKit, holosolActionProvider } from "@coinbase/agentkit";

const agentKit = await AgentKit.from({
  walletProvider,
  actionProviders: [holosolActionProvider()],
});
```

## Configuration (Optional)

No API key is required. Optional overrides can be passed to `holosolActionProvider({ ... })` or set via environment variables:

- `HOLOSOL_BASE_URL` (default: `https://holosol.xyz`)
- `HOLOSOL_FTL_URL` (default: `https://ftl.holosol.xyz`)
- `HOLOSOL_SESSION_TOKEN` (optional default Zero-SDK session token from `/x402/claim`)
