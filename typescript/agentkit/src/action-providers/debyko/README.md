# DEBYKO Action Provider

Typed actions for the DEBYKO market-data API.

An AgentKit agent can already discover, call, and pay DEBYKO through the built-in x402 provider and the
[Agentic Market listing](https://agentic.market/services/api-debyko-com). This provider does not replace
that path. It adds DEBYKO descriptions, DQL guidance on screen, passthrough of `code`, `message` and `hint`,
an optional Bearer key that never falls back to x402, and a per-call cap checked before anything is signed.

The payment path uses the same client as the x402 provider: `x402Client`, `toSigner()` with `readContract`,
`registerExactEvmScheme`, and `wrapFetchWithPayment`. Registration is limited to `eip155:8453`. The library's
default spend control is one dollar, so offers that are not an exact payment in native USDC on that network,
to DEBYKO's own address (`0x17b2c55872338727660aa77776a4056a1a3158ec`), at or under the cap, are dropped
before a signature. The cap defaults to 0.05 USDC. A `PAYMENT-REQUIRED` header that cannot be read is refused
the same way.

`apiKey` sends `Authorization: Bearer` and does not enter x402. A failed Bearer response keeps its `code`,
`message` and `hint`.

Every request has a 30 second timeout and refuses redirects. A response is read up to 10 MB, reduced to an
allowlist of fields and sanitized before the model sees it. A result longer than about 50,000 characters is
cut between list entries, and `notes` says what was cut or left out. Raw venue messages are not returned.

DEBYKO settles the payment before it sends the data, and the answer carries `PAYMENT-RESPONSE`. The result is then
`{ result, paymentResponse }`, with the transaction hash, network and payer. If the settlement is refused, the
answer is a 402 with the reason, no data, and nothing is charged. If it takes longer than about five seconds, the
data is sent without the header and the settlement finishes afterwards: the JSON is returned as it is, and no
transaction hash is invented. An answer that holds no recorded data is not charged and has no header.

Guide: [Use DEBYKO from AgentKit](https://docs.debyko.com/api/agentkit/). DQL: [https://docs.debyko.com/dql/guide/](https://docs.debyko.com/dql/guide/).

## Actions

| action | request | price |
| --- | --- | --- |
| `debyko_snapshots` | `POST /v2/snapshots` | 0.005 USDC |
| `debyko_screen` | `POST /v2/screen` | 0.01 USDC |
| `debyko_history` | `POST /v2/snapshots/history` | 0.02 USDC |

`debyko_screen` takes a DQL query, a limit and `include_unknown`. Names in the query come from the catalogue.
Each value carries its venue, its age and its status. A stale value is withheld.

```typescript
import { debykoActionProvider } from "@coinbase/agentkit";

const provider = debykoActionProvider({ maxPaymentUsdc: 0.05 });
```
