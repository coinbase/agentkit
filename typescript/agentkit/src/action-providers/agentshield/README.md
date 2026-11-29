# agentshield.live Action Provider

This provider adds pre-payment checks from [agentshield.live](https://agentshield.live) to AgentKit. Each check is one HTTP request, paid per call with USDC on Base through the [x402 payment protocol](https://www.x402.org/) from the agent's EVM wallet.

## Setup

No API key is needed. The wallet must be on Base mainnet and hold a small amount of USDC.

```typescript
import { AgentKit, agentshieldActionProvider } from "@coinbase/agentkit";

const agentkit = await AgentKit.from({
  walletProvider,
  actionProviders: [agentshieldActionProvider({ maxPaymentUsdc: 0.05 })],
});
```

| Option           | Default                                             | Description                                         |
| ---------------- | --------------------------------------------------- | --------------------------------------------------- |
| `maxPaymentUsdc` | `0.05` (or `AGENTSHIELD_MAX_PAYMENT_USDC` env var)  | Hard cap per payment, enforced by x402 spend controls |
| `agentRef`       | `"agentkit"`                                        | Value of the `x-agent-ref` request header           |

## Actions

| Action           | Route            | Price     | Description                                                                                                   |
| ---------------- | ---------------- | --------- | ------------------------------------------------------------------------------------------------------------- |
| `payee_check`    | `POST /payee`    | 0.05 USDC | Company register, EU VIES or GLEIF lookup, legal name match and IBAN format. Returns `decision` (`proceed` or `review`), `failed`, `legal_name`, `name_match`. |
| `transfer_check` | `POST /transfer` | 0.02 USDC | IBAN checksum and national format, BIC, amount and currency. Returns `ok` and `failed`.                       |
| `invoice_check`  | `POST /invoice`  | 0.03 USDC | Net, VAT and gross consistency and the country standard VAT rate. Returns `ok` and `failed`.                  |

## Limits

- `payee_check` is not a sanctions screen and does not prove who holds a bank account.
- Unknown or incomplete input is answered with an unpaid 404 (`X-AgentShield-Retryable: false`). The action returns `charged: false` and no payment is signed.
- Fields are sent as a JSON body, so IBANs and names do not appear in URLs.

## Network Support

Base mainnet only (`eip155:8453`).
