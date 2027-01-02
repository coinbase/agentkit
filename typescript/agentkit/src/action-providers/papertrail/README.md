# PaperTrail Action Provider

The PaperTrail Action Provider enables AI agents to query quantitative prediction market arbitrage opportunities, meteorological consensus models, breaking resolution feeds, and Base L2 gas telemetry via x402 micropayments.

## Actions

- **`get_oracle_arb_sniper`**: Fetches live Polymarket post-settlement and UMA dispute window arbitrage opportunities ($0.005 USDC on Base).
- **`get_weather_consensus`**: Fetches numerical weather prediction ensemble (ECMWF, GFS) edge against Polymarket temperature brackets ($0.005 USDC on Base).
- **`get_breaking_resolution`**: Queries official breaking resolution feeds (AP, NOAA, BLS consensus) for fast settlement discount sweeps ($0.002 USDC on Base).
- **`get_base_gas_oracle`**: Fetches real-time Base L2 base fee and priority fee recommendations ($0.001 USDC on Base).

## Network Support

This action provider supports EVM on `base-mainnet` (`eip155:8453`).

## Usage

```typescript
import { papertrailActionProvider } from "@coinbase/agentkit";

const agentKit = await AgentKit.from({
  walletProvider,
  actionProviders: [papertrailActionProvider()],
});
```
