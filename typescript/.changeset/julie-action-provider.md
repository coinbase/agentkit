---
"@coinbase/agentkit": patch
---

Added a Julie Security Network action provider (`julieActionProvider`) with `audit_contract`, `check_honeypot`, and `quarantine_status` actions for honeypot/quarantine checks across 35 EVM chains plus Solana. The provider is read-only, holds no keys, and fails closed on HTTP 402 by returning the x402 payment terms ($0.01, Base USDC, after 10 free checks per UTC day) instead of paying automatically.
