---
"@coinbase/agentkit": patch
---

Fixed the x402 actions reporting "Payment was not settled" for any response other than 200. Settlement is now read from the payment response header, and all 2xx responses count as successful.
