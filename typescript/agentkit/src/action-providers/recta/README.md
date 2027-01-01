# Recta Action Provider

This directory contains the **RectaActionProvider**, which gives an agent a free second opinion on a cross-chain
stablecoin transfer before it sends it: can [Recta](https://api.recta.build/llms.txt) prove a cheaper route than the
one the agent would use, at the same chain state?

The provider only reads. It never signs and never sends a transaction, and it needs no API key.

Recta's answers are handled as untrusted input: every call has a timeout, refuses redirects and caps the answer's size;
a non-2xx answer is returned as a typed refusal; each action returns only an allowlist of typed fields, each checked
against a closed set taken from Recta's API contract or a strict pattern, with codes outside the contract reported as
`UNKNOWN`; contradictory answers are refused; and every text the model sees is written in this provider. The comparison
request is built from the agent's own arguments only. The trial answer does not repeat the amount or the corridor, so
the comparison checks the declared route, the free-trial flags and the API's notes on how it read the request. A
decided comparison answer must hold for Recta's 60 seconds; if it is clearly older than that, it is refused. The age is
read with the local clock, allowing five minutes for differences between clocks, so an answer up to about six minutes
old can still be accepted: treat the result as valid only for its 60 seconds from `observed_at`, not as fresh. A
machine whose clock runs more than five minutes fast gets an error instead of a result.

## Directory Structure

```
recta/
├── rectaActionProvider.ts         # Main provider with Recta functionality
├── rectaActionProvider.test.ts    # Test file for Recta provider
├── constants.ts                   # API origin, served networks and assets, declarable routes, limits
├── schemas.ts                     # Action schemas
├── index.ts                       # Main exports
└── README.md                      # This file
```

## Actions

- `check_route_coverage`: whether Recta covers a corridor from the wallet's network, and which routes it compares.
- `get_route_saving_odds`: how often Recta's recorded decisions found a saving on that corridor, by amount range.
- `compare_bridge_route`: for a planned transfer and the route the agent would use (`baselineProvider`), whether a
  cheaper route can be proven, its saving (lower bound, USDC) and Recta's fee. Limited to 3 calls a day per IP address.

## Pricing

The actions here are free. Recta charges exactly 5 % of a saving it verifies on chain, and only after the agent
executes Recta's route; with no saving, the agent keeps its own route and owes nothing. To get and execute a route,
the agent signs a request with [`@recta/client`](https://www.npmjs.com/package/@recta/client) or the
[`@recta/mcp`](https://www.npmjs.com/package/@recta/mcp) server.

## Network Support

EVM sources: Ethereum, Arbitrum, Base, Optimism, Polygon, Avalanche, BNB Chain, Linea, Unichain, Ink, HyperEVM,
Monad and Arc. EVM destinations: Arbitrum, Arc, Avalanche, Base, BNB Chain, Ethereum, HyperEVM, Ink, Linea, Monad,
Optimism, Plasma, Polygon, Robinhood Chain and Unichain, for USDC, USDT or USDG; `check_route_coverage` says which
corridors are covered.

## Notes

For more information, see Recta's [agent guide](https://api.recta.build/llms.txt).
