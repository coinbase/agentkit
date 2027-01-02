---
"@coinbase/agentkit": minor
---

Added the Agentic Finance Graph action provider: read-only actions that check an ERC-8004 agent or a payment destination on Base against observed, receipt-checked payments before the agent pays it (`check_agent`, `get_agent_statement`, `check_payee`, `check_x402_payment`, `get_agent_economy_overview`). `check_x402_payment` checks an x402 payment request before signing: whether the payTo is listed for the resource's site, whether it is a planted look-alike, whether the wallet was taken over, and how the amount compares with what that address is usually paid. No API key or wallet access is required.
