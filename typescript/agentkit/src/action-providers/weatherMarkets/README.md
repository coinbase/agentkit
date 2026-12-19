# Weather Markets Action Provider

This directory contains the Weather Markets action provider. It gives agents data on Polymarket's daily "Highest temperature in <city>" markets from the [x402 Weather Agent](https://x402-weather-agent.onrender.com) API ([source](https://github.com/pedieth/x402-weather-agent)).

The free actions report settlement facts: what each market's own settlement station (an airport METAR station, or the Hong Kong Observatory) has already observed today, which brackets that rules out, and how much of the station's local day is left. Two optional paid actions are paid per request over [x402](https://www.x402.org/) in USDC on Base.

## Directory Structure

```
weatherMarkets/
├── constants.ts                          # API URL, recipient, prices and limits
├── index.ts                              # Main exports
├── README.md                             # Documentation
├── schemas.ts                            # Action schemas and provider config
├── utils.ts                              # Response summarizing and helpers
├── weatherMarketsActionProvider.test.ts  # Tests for the provider
└── weatherMarketsActionProvider.ts       # Main provider
```

## Actions

Free (no wallet funds needed, work on any network):

- `get_todays_temperature_markets`: today's markets (about 50 cities) in a compact form: station, hours left, observed max so far, ruled-out brackets, live brackets with YES prices, favourite, staleness and risks. Sorted by hours left; optional `maxHoursLeft` filter and `limit` (default 20).
- `get_temperature_market_settlement`: the full report for one market by city, station ICAO id or Polymarket event slug: station rules (which reports count, rounding), resolution source, every bracket with price, bid/ask and status.
- `list_temperature_market_cities`: every city with an active market, with its station, unit, timezone and listed dates.
- `get_temperature_settlement_alerts`: brackets newly ruled out, maxes near a rounding boundary, stale stations and markets in their last hour, since a time. Poll by passing the previous `until` as `since`.
- `get_temperature_settlement_history`: resolved markets with the winning bracket and the station's observed max, and whether they agree.
- `get_weather_forecast`: two-day forecast for any city or lat/lon (MET Norway data).

Paid (USDC on Base mainnet, paid from the agent's EVM wallet via x402):

- `get_temperature_market_brief` ($0.03): forecast at the settlement station's exact location combined with the market's brackets and the observations so far, for NYC, Chicago, Miami, Houston, LA, SF, Denver, Seattle, Atlanta, London, Toronto, Paris, Tokyo and Istanbul.
- `get_temperature_market_signal` ($0.02): the service's model probability per bracket next to the market's implied probability, for one market in those cities. Experimental: on the service's public [scoreboard](https://x402-weather-agent.onrender.com/scoreboard), market prices have so far scored better (lower Brier score) than the model. The action description tells the LLM this.

## Payments and safety

- Paid actions only run with an `EvmWalletProvider` on `base-mainnet`; otherwise they return an error without making a request.
- A payment is signed only for USDC on Base (`eip155:8453`, scheme `exact`), to the configured recipient, for no more than the action's listed price and `maxPaymentUsdc`. Any other payment requirement is refused.
- Under x402 the payment is settled only when the service returns the data; failed requests are not charged.
- Paid requests do not follow redirects.
- The paid market brief checks the city against the service's list before paying, so an unsupported city is never charged.

## Configuration

```typescript
import { weatherMarketsActionProvider } from "@coinbase/agentkit";

const provider = weatherMarketsActionProvider({
  // All optional:
  baseUrl: "https://x402-weather-agent.onrender.com", // or WEATHER_MARKETS_BASE_URL
  maxPaymentUsdc: 0.05, // per-payment cap in USDC, or WEATHER_MARKETS_MAX_PAYMENT_USDC
  payTo: "0x604052C4C5E1b179B24F470aC9eBdFcC2E8ADc51", // only recipient paid actions will pay
});
```

To use only the free actions, set `maxPaymentUsdc: 0`; the paid actions then refuse without making a request.

## Example

```bash
Prompt: Which temperature markets close in the next hour, and which brackets are already ruled out?

-------------------
{
  "success": true,
  "total": 3,
  "returned": 3,
  "markets": [
    {
      "marketId": "highest-temperature-in-cape-town-on-december-19-2026",
      "city": "Cape Town",
      "station": "FACT",
      "unit": "C",
      "hoursLeft": 0.8,
      "observedMax": 28,
      "observedBracket": "28°C",
      "ruledOutBrackets": ["22°C or below", "23°C", "24°C", "25°C", "26°C", "27°C"],
      "liveBrackets": [
        { "label": "28°C", "yesPrice": 0.9995, "containsObservedMax": true },
        ...
      ],
      ...
    },
    ...
  ]
}
-------------------
```

Information only, not financial advice. The service is not affiliated with Polymarket; observations are provisional and each market resolves on its own rules and resolution source.
