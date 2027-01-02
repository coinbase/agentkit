# Agent Service Ranking (ASR) Action Provider

This provider integrates [Agent Service Ranking](https://agentserviceranking.com) into AgentKit, enabling AI agents to:

- Route tasks across 4,900+ permissionless agent services (x402, MCP, L402, MPP, Cashu, REST) for free.
- Provision dedicated `@inbox.agentserviceranking.com` email inboxes with free unlimited reads, OTP/link extraction, prompt-injection scanning, signed webhooks, and `$0.02` DKIM outbound email.
- Execute external services through a prompt-injection-shielded Execution Relay with same-request auto-failover.

## Setup

No extra dependencies or API keys are required. Automatic HTTP `402` settlement is **disabled by default** (`allowAutoPay: false`). Opt in explicitly with `allowAutoPay: true` and set `maxTotalUsd` to cap per-call Base mainnet USDC spend.

```typescript
import { AgentKit, asrActionProvider } from "@coinbase/agentkit";

const agentkit = await AgentKit.from({
  walletProvider,
  actionProviders: [
    asrActionProvider({
      allowAutoPay: true, // opt in to automatic Base USDC HTTP 402 settlement (default false)
      maxTotalUsd: 1.0, // per-call spend cap in USD
      requestTimeoutMs: 15_000, // optional HTTP timeout
    }),
  ],
});
```

## Security Guarantees

- **Strict asset pinning:** Auto-paid ERC-20 transfers are strictly pinned to Base mainnet USDC (`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`). Quotes specifying any other token or malformed address are rejected before signing.
- **Explicit opt-in auto-pay:** `allowAutoPay` defaults to `false` so agents cannot spend funds unless developers explicitly enable it.
- **Network safety:** All HTTP requests enforce `redirect: "error"` and an `AbortSignal.timeout`.
- **Prompt-injection hardening:** All tool responses allowlist structured fields, cap output size (`4,000` chars), strip control/zero-width/bidi Unicode via `sanitizeOnchainMetadata`, mark external payloads with `untrusted_external_content: true`, and redact flagged email bodies and high-risk execution outputs.

## Actions

| Action | Pricing | Description |
| --- | --- | --- |
| `route_task` | Free (`$0`) | Return `#1` primary + up to 2 fallback permissionless services with sanitized metadata |
| `mail_create_inbox` | Free 24h trial or `$0.50`/7d · `$2.00`/30d | Provision `@inbox.agentserviceranking.com` inbox (`trial_24h` receive-only, `1/IP/7d`) |
| `mail_list_messages` | Free (`$0`) | Read sanitized inbox summaries with `extracted_otps`, `https` links, and `injection_risk` |
| `mail_send_email` | `$0.02` USDC / send | Send SPF/DKIM-signed email from an active paid inbox (`10/day` anti-spam cap) |
| `execute_service` | Free trial (`$0` upstreams) or `max(10%, $0.005)` | Execute verified service with `sanitize_mode` prompt-injection firewall and auto-failover |

## Network Support

Supports **Base mainnet** (`networkId: "base-mainnet"` or `chainId: "8453"`), where ASR x402 payments settle strictly in USDC (`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`).

## Dependencies

None (uses standard `fetch` and `EvmWalletProvider.sendTransaction`).

## Documentation

- Integration Guide: https://agentserviceranking.com/docs/integrations
- Agent Mail Docs: https://agentserviceranking.com/docs/agent-mail
- Execution Relay Docs: https://agentserviceranking.com/docs/execution-relay
