# Spec72 Action Provider

This directory contains the **Spec72** action provider implementation for Coinbase AgentKit, giving AI agents deterministic pre-flight security checks before paying an x402 endpoint, signing an EVM transaction, swapping an unfamiliar token, interacting with an unknown address, or acting on untrusted text.

## Getting Started

Pay-per-call via x402, no signup.

- **Pay-per-call (x402 v2):** All actions support x402 v2 payment terms in USDC on Base, Polygon, or Solana. Calling a paid endpoint without payment returns structured HTTP 402 payment terms; sign and retry with `paymentSignature`.
- **Optional prepaid API key:** If you prefer prepaid credit packs ([spec72.dev/pricing](https://spec72.dev/pricing)), set `SPEC72_API_KEY` or pass `apiKey` in the constructor.

### Security Defaults

- `baseUrl` is pinned to `https://spec72.dev`. Custom hosts (including subdomains of `spec72.dev`), non-https URLs, URLs with embedded credentials, and non-default ports are rejected in the constructor and before every call.
- `X-Spec72-Key` is sent **only** to `https://spec72.dev`. The legacy `allowUnsafeCustomHostKey` option and `SPEC72_ALLOW_UNSAFE_KEY_HOST` environment variable do not enable custom hosts.
- HTTP redirects are blocked (`redirect: "error"`) so credentials cannot be forwarded cross-origin.
- `apiKey` and `s72_*` tokens are redacted across all response surfaces (200 JSON, 402 headers/body, and error strings).

### Environment Variables

```bash
SPEC72_API_KEY=s72_live_... # Optional
```

### Usage

```typescript
import { AgentKit, spec72ActionProvider } from "@coinbase/agentkit";

const agentKit = await AgentKit.from({
  walletProvider,
  actionProviders: [
    spec72ActionProvider({
      // apiKey is optional for prepaid credits; omit to use pay-per-call via x402, no signup
      apiKey: process.env.SPEC72_API_KEY,
    }),
  ],
});
```

## Actions

| Action | Endpoint | Pricing | Notes |
| --- | --- | --- | --- |
| `pay_guard` | `POST /api/a2a/pay-guard` | $0.005 USDC | Pre-payment policy & x402 endpoint check; returns allow / block / needs-confirmation (**Advisory only**) |
| `tx_check` | `POST /api/a2a/tx-check` | $0.02 USDC | Pre-sign EVM tx / EIP-712 / ERC-4337 / EIP-7702 check (**Advisory only**) |
| `address_risk` | `POST /api/a2a/address-risk` | $0.05 USDC | OFAC sanctions & drainer/phishing address screening (**Advisory only**) |
| `token_risk` | `POST /api/a2a/token-risk` | $0.008 USDC | Pre-swap ERC-20 honeypot & tax simulation (**Advisory only**) |
| `prompt_firewall` | `POST /api/a2a/prompt-firewall` | $0.005 USDC | Prompt-injection & tool-poisoning scan (**Advisory only**) |

## Directory Structure

```
spec72/
├── constants.ts                   # Spec72 API endpoints and headers
├── index.ts                       # Public exports
├── README.md                      # Documentation
├── schemas.ts                     # Zod input schemas
├── spec72ActionProvider.test.ts   # Unit tests
├── spec72ActionProvider.ts        # Main ActionProvider implementation
├── types.ts                       # TypeScript interfaces
└── utils.ts                       # HTTP, redirect/host guard, x402 402 decoding, and secret redaction
```

## Scope & Limitations

All Spec72 checks are deterministic and **advisory only**. They do not guarantee absence of risk, execute transactions on behalf of the agent, or constitute formal security certification or regulatory compliance.
