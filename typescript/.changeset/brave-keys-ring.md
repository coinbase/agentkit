---
"@coinbase/agentkit": patch
---

Added an optional `apiKey` setting (or `PYTH_API_KEY`) to `pythActionProvider`, which Pyth now requires to fetch prices. Without a valid key, `fetch_price` explains what is missing.
