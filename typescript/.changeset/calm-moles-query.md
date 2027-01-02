---
"@coinbase/agentkit": patch
---

Fixed `query_streams` reading the Base mainnet subgraph on Base Sepolia, and returning an empty list instead of an error when the subgraph request failed.
