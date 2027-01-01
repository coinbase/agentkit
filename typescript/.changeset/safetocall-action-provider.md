---
"@coinbase/agentkit": patch
---

Added a SafeToCall action provider with a `check_contract_before_send` action that checks an EVM contract (read-only) for recent code changes, queued timelock changes and who can change it, paid per call over x402 or via a daily free tier. The API URL must be https, redirects are never followed, responses are size-limited, wallet payments are pinned to USDC on Base and SafeToCall's receiving address, and the answer reaches the agent only as an allowlist of cleaned, bounded fields.
