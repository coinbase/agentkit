---
"@coinbase/agentkit": patch
---

Derive `details.paymentUsed` in `retry_http_request_with_x402` from the created payment authorization and return an error if it disagrees with `selectedPaymentOption`.
