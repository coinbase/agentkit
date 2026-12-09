---
"@coinbase/agentkit": patch
---

Added a SafeToCall action provider with a `check_contract_before_send` action that checks an EVM contract (read-only) for recent code changes, queued timelock changes and who can change it, paid per call over x402 or via a daily free tier.
