---
"@coinbase/agentkit": patch
---

Fixed `execute_swap_on_0x` ignoring insufficient sell token balance: it now reads `issues.balance` from the 0x response and stops before sending the approval transaction.
