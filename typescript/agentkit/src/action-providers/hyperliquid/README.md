# Hyperliquid Action Provider

This directory contains the **HyperliquidActionProvider** implementation, which provides read-only actions for Hyperliquid market and account data. It is built on the Siebly Hyperliquid SDK (`@siebly/hyperliquid-api`).

No API key or private key is needed: every action reads public Hyperliquid data through the Hyperliquid info API.

## Directory Structure

```
hyperliquid/
├── hyperliquidActionProvider.ts       # Main provider with Hyperliquid functionality
├── hyperliquidActionProvider.test.ts  # Unit tests for the Hyperliquid provider
├── schemas.ts                         # Input schemas for the Hyperliquid actions
├── index.ts                           # Main exports
└── README.md                          # This file
```

## Actions

| Action | Description |
| --- | --- |
| `get_mids` | Current mid prices for Hyperliquid perp and spot markets, optionally filtered by coin |
| `get_l2_book` | Level 2 order book snapshot for one coin, with bids, asks and the spread |
| `get_candles` | OHLCV candles for one coin at a chosen interval |
| `get_perp_meta_and_asset_ctxs` | Perp universe with mark, oracle and mid price, funding, open interest, 24h volume and max leverage |
| `get_funding_history` | Historical hourly funding rates for one perp coin |
| `get_clearinghouse_state` | Public perp account summary for an address: margin summary, withdrawable balance and open positions |
| `get_open_orders` | Open orders for a public address, including trigger price, order type and reduce-only fields |
| `get_spot_balances` | Spot token balances for a public address |

Every action returns stringified JSON with a `success` field. SDK or network errors come back as `{ "success": false, "error": "..." }` so the agent can read them and recover.

## Usage Examples

```typescript
import { AgentKit, hyperliquidActionProvider } from "@coinbase/agentkit";

const agentKit = await AgentKit.from({
  actionProviders: [hyperliquidActionProvider()],
});
```

Read Hyperliquid testnet instead of mainnet:

```typescript
const provider = hyperliquidActionProvider({ testnet: true });
```

Call an action directly:

```typescript
const mids = await provider.getMids({ coins: ["BTC", "ETH"], limit: 10 });
const book = await provider.getL2Book({ coin: "BTC", levels: 5 });
```

## Example output

Live run against Hyperliquid mainnet, `get_mids` with `{ "coins": ["BTC", "ETH", "SOL", "HYPE"] }`:

```json
{
  "success": true,
  "total": 1436,
  "returned": 4,
  "mids": {
    "BTC": "47469.5",
    "ETH": "1467.25",
    "HYPE": "61.1735",
    "SOL": "59.0675"
  }
}
```

## Frequently raised questions

**Does this provider place orders or need a private key?**
No. All eight actions are read-only and use public Hyperliquid data, so no API key, private key or wallet signature is needed.

**Which SDK does it use?**
It uses the Siebly Hyperliquid SDK, [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api), for every request.

**Can I use Hyperliquid testnet?**
Yes. Pass `{ testnet: true }` to `hyperliquidActionProvider()`, or pass your own SDK client with `{ client }`.

**Which networks does it support?**
`supportsNetwork` returns true for every network, because Hyperliquid data is read over its own HTTP API.

## Links

- Siebly Hyperliquid SDK on npm: https://www.npmjs.com/package/@siebly/hyperliquid-api
- Siebly Hyperliquid docs: https://sieblyio.github.io/docs/hyperliquid/
