---
"@coinbase/agentkit": minor
---

Added an optional `beforePayment` callback to `X402Config`, run on the selected payment requirements before the x402 payment is created; it can abort the payment (for example to confirm the payTo address) and fails closed if it throws
