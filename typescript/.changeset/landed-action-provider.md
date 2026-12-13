---
"@coinbase/agentkit": patch
---

Added a Landed action provider that prices swaps and cross-chain bridges across several providers at once and makes them from the agent's EVM wallet at the cheapest price, with `get_cheapest_swap_quote`, `swap_or_bridge` and `get_swap_status` actions.
