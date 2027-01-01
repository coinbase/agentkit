---
"@coinbase/agentkit": patch
---

Fixed `wrap_superfluid_token` wrapping the wrong amount for underlying tokens without 18 decimals (e.g. USDC) by passing `upgrade` an 18-decimal amount.
