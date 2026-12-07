# Token Verdict Action Provider

Check a token for rug-pull and honeypot risk before the agent trades it. Each call is paid per request
over [x402](https://x402.org) in USDC on Base from the agent's own wallet: no API key, no account.

## Directory Structure

```
tokenVerdict/
├── tokenVerdictActionProvider.ts       # Main provider
├── tokenVerdictActionProvider.test.ts  # Tests
├── schemas.ts                          # Action schemas
├── index.ts                            # Exports
└── README.md                           # This file
```

## Actions

- `get_token_verdict` (about $0.01): a letter grade A–F, a one-line explanation, the top reasons,
  whether the token can be sold (live sell simulation), its sell tax, and for fresh launches the
  probability it rugs within 6 hours.
- `vet_token` (about $0.02): the full evidence behind the verdict (contract checks, simulation,
  liquidity-drain trend, wash-trading check, market data).

Tokens on Base, Ethereum, BSC, Polygon, Arbitrum, Optimism and Solana can be checked. Payment always
settles on Base, so the wallet must be on `base-mainnet` and hold a little USDC.

## Configuration

```typescript
import { tokenVerdictActionProvider } from "@coinbase/agentkit";

const provider = tokenVerdictActionProvider({
  maxPaymentUsdc: 0.05, // per-call cap (default 0.05)
  apiUrl: "https://x402-seller-m8nx.onrender.com", // default
});
```

## Grades

| Grade | Meaning |
| --- | --- |
| A | Can be sold, normal taxes, no flags |
| B | Can be sold, but a soft flag (e.g. mintable, LP unlocked) or partial data |
| C | Caution on an established token |
| D | Caution on a fresh launch (no hard red flag yet, but fresh launches rug often) |
| F | Avoid: honeypot, scam flag, draining liquidity, or a fresh launch in the high-risk band |

Not financial advice.
