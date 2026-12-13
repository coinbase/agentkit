# Landed Action Provider

This directory contains the **LandedActionProvider** implementation. It prices a token swap or cross-chain bridge with several providers at once through the [Landed](https://landedfx.com) API, and makes the swap with the agent's EVM wallet at the cheapest price.

Landed compares providers such as Relay, NEAR Intents and Circle CCTP by what actually arrives after fees and gas. It also routes to and from non-EVM chains such as Solana, Bitcoin and Tron.

## Directory Structure

```
landed/
├── landedActionProvider.ts        # Main provider with Landed functionality
├── landedActionProvider.test.ts   # Tests
├── schemas.ts                     # Action schemas
├── constants.ts                   # API URL, network map, timeouts
├── types.ts                       # Landed API response types
├── index.ts                       # Main exports
└── README.md                      # This file
```

## Actions

- `get_cheapest_swap_quote`: Prices a swap or bridge with every provider and returns the cheapest, with the alternatives
  - Sends nothing and needs no funds
  - Works for destinations on any chain Landed routes, including non-EVM ones

- `swap_or_bridge`: Swaps or bridges tokens from the wallet's current network at the cheapest price
  - Gets an executable quote for this wallet. Then it either signs the route's steps (approval and deposit) or makes one transfer to a deposit address
  - Checks every step is a plain transaction from this wallet on this network before sending anything
  - Refuses when less than `minAmountOut` would arrive
  - Refunds go back to the wallet on the sending network

- `get_swap_status`: Follows a swap to the end, by `orderId` or by `provider` and `trackingId`

## Network Support

The wallet can send from these networks:

- Ethereum (`ethereum-mainnet`)
- Base (`base-mainnet`)
- Arbitrum (`arbitrum-mainnet`)
- Optimism (`optimism-mainnet`)
- Polygon (`polygon-mainnet`)

Destinations can be any chain Landed routes. Name an EVM destination with its AgentKit network id. Name any other with its Landed chain id (`sol`, `btc`, `tron` and so on, listed at `GET https://api.landedfx.com/api/v1/swap/assets`). Landed supports mainnets only.

## Configuration

No API key is needed for quotes, for swaps funded by signing steps, or for status checks.

```typescript
const provider = landedActionProvider();
```

With an API key, swaps paid to a deposit address are made as Landed orders, which Landed tracks for you. Passing the same `idempotencyKey` again returns the first order, which is only paid while Landed shows nothing sent to it.

```typescript
const provider = landedActionProvider({
  apiKey: "your-landed-api-key",
});
```

You can also set the API key with an environment variable:

```
LANDED_API_KEY=your-landed-api-key
```

## Notes

- All token amounts are in whole units (e.g. "25" USDC, not 25000000)
- Tokens can be given as a symbol (`USDC`, `ETH`) or a contract address on that network
- Always set `recipient` explicitly. A wallet may not have the same address on another network, and non-EVM chains use different address formats
- Routes that need two swaps in a row (`via` in a quote) are refused. Swap to the intermediate token first
- Each payment has an `idempotencyKey` (generated if not given, and returned). While the provider instance lives, a second call with the same key sends nothing and returns the first payment, including when a receipt wait failed. A key is freed only when its transaction reverted, since that moved nothing
- After a restart, only Landed's order state protects a retry, and only with an API key. Check `get_swap_status` before retrying a failed call

For more information, see the [Landed API reference](https://api.landedfx.com/docs).
