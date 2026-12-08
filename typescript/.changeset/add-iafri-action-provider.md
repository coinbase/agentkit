---
"@coinbase/agentkit": minor
---

Added `IafriActionProvider` (`iafriActionProvider`) wrapping 4 live x402-paid endpoints from `https://x402.iafri.com` (`iafri_tx_guard`, `iafri_ofac_screen`, `iafri_base_swap_quote`, and `iafri_perp_funding_arb`) using AgentKit's existing `@x402/fetch`, `@x402/evm`, and `@x402/svm` packages with zero new dependencies.
