---
"@coinbase/agentkit": minor
---

Added native, zero-dependency pre-sign spend policy guardrails (`spendPolicy` and reservation-safe `MemoryX402SpendLedger`) to `X402ActionProvider`, enforcing `allowedPayTo`, `pinnedPayToByOrigin`, per-call/per-origin-window/session atomic caps, failure cooldown circuit breaking, and live 402 pre-sign validation across `make_http_request_with_x402` and `retry_http_request_with_x402`.
