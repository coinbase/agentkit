---
"@coinbase/agentkit": minor
---

Added the `qstateNotaryActionProvider` with `notarize_hash`, `notarize_batch` and `verify_receipt` actions. It notarizes digests with the qstate post-quantum notary (receipts signed with ML-DSA-87 and SLH-DSA-SHAKE-256f), paying $0.01 per digest or $0.10 per batch of up to 1,000 in USDC on Base over x402, capped by `maxPaymentUsdc`. Verification is free.
