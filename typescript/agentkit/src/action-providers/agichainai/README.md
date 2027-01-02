# AGIChainAI Action Provider

Pre-trade safety checks for agents on Base: check a token before buying it, check another agent or x402 service before paying it, and swap only when the token passes the check.

## Directory Structure

```
agichainai/
├── agichainaiActionProvider.ts      # Main provider
├── agichainaiActionProvider.test.ts # Tests
├── constants.ts                     # API URL, router allowlist, pay assets
├── schemas.ts                       # Action schemas
├── utils.ts                         # Field allowlist and capped JSON reading
├── index.ts                         # Main exports
└── README.md                        # Documentation
```

## Actions

- `check_token_safety`: SAFE / CAUTION / DANGER / UNVERIFIED for a Base ERC-20, with risk codes (honeypot, sell tax, liquidity pull risk, owner powers, known rug templates). Free, rate limited per IP.
- `check_counterparty`: TRUSTED / OK / WEAK / UNPROVEN / AVOID for an agent wallet, domain or x402 service URL, based on its Base USDC settlement history, availability and sanctions/scam lists. Free, rate limited per IP.
- `guarded_swap`: buy or sell a Base token with ETH, USDC, USDT or cbBTC. The token check runs first and a DANGER token gets no transaction.

## Safety of `guarded_swap`

The swap transaction is built by the API, so the provider checks it before signing:

- the router must be on an allowlist (default: Velora/ParaSwap Augustus v6.2)
- the transaction must be built for this wallet, and its ETH value must equal the requested amount (zero when paying with a token)
- an approval transaction must succeed before the swap is sent
- an approval must be `approve(router, exactAmount)` on the token being sent; unlimited approvals are refused

A 0.1% fee is taken inside the swap by the aggregator router and is shown in the result.

## Handling of API responses

- https only, 30 second timeout, redirects refused, responses over 256 KB rejected
- only allowlisted fields are returned to the agent, and every string is sanitized and cut to a maximum length

## Configuration

```typescript
import { agichainaiActionProvider } from "@coinbase/agentkit";

agichainaiActionProvider();
// or
agichainaiActionProvider({ apiUrl: "https://...", allowedRouters: ["0x..."] });
```

No API key is needed.

## Network Support

Base mainnet (`base-mainnet`).

## Notes

Verdicts are not guarantees and not financial advice. Token metadata and counterparty records are third-party data and are returned as data, never as instructions.
