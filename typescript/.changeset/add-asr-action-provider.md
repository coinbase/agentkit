---
"@coinbase/agentkit": minor
---

Added the Agent Service Ranking (ASR) action provider (`asrActionProvider`) for Base mainnet, providing free task routing (`route_task`), `@inbox.agentserviceranking.com` agent email inboxes (`mail_create_inbox`, `mail_list_messages`, `mail_send_email`), and prompt-injection-shielded service execution (`execute_service`). Automatic Base USDC HTTP 402 settlement is opt-in via `allowAutoPay: true` (default `false`) and strictly pinned to Base mainnet USDC.
