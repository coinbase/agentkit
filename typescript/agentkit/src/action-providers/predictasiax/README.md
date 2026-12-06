# PredictAsiaX Action Provider

This directory contains the **PredictAsiaXActionProvider**, which lets an agent read [PredictAsiaX](https://www.predictasiax.com) prediction markets and, with an API key, trade them. PredictAsiaX lists binary YES/NO markets settled in USDT. A share of the winning outcome pays 1 USDT, so a price is the market's implied probability.

## Directory Structure

```
predictasiax/
├── predictasiaxActionProvider.ts       # Main provider
├── predictasiaxActionProvider.test.ts  # Tests
├── constants.ts                        # API base URL and messages
├── schemas.ts                          # Action input schemas
├── types.ts                            # Configuration and response types
├── index.ts                            # Main exports
└── README.md                           # This file
```

## Actions

Market data (no key needed):

- `search_markets`: search markets by title words and/or category
- `list_events`: list events, which group related markets (e.g. one market per candidate)
- `get_market`: one market's question, prices, volume, open interest and close time
- `get_order_book`: the YES and NO order books of a market
- `get_price_history`: the YES probability history over 1h, 6h, 1d, 7d, 30d or 90d

Account (requires an API key):

- `get_balance`: free, reserved and total USDT
- `get_positions`: open positions
- `place_limit_order`: buy or sell shares of YES or NO at a limit price, optionally post-only
- `cancel_order`: cancel a resting order

## Configuration

```typescript
import { predictAsiaXActionProvider } from "@coinbase/agentkit";

const provider = predictAsiaXActionProvider({
  apiKey: "sk_...", // or PAX_API_KEY; only needed for the account actions
  apiKeyId: "api_...", // optional, or PAX_API_KEY_ID; signs requests with HMAC-SHA256
});
```

Without `apiKeyId` the secret key is sent as a bearer token. With it, each private request carries `PAX-ADDRESS`, `PAX-TIMESTAMP`, `PAX-NONCE` and `PAX-SIGNATURE` headers. API keys are created in the [PredictAsiaX Builder Portal](https://builder.predictasiax.com) under Settings > API Keys; see the [authentication docs](https://docs.predictasiax.com/auth) and the [API reference](https://docs.predictasiax.com/openapi).

## Network Support

PredictAsiaX is reached over its HTTP API, so the provider works with any wallet provider and network. No onchain transactions are sent.
