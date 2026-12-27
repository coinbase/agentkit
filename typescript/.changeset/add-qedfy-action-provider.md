---
"@coinbase/agentkit": patch
---

Added `qedfyActionProvider`: a pre-execution solvency check before USDC payouts on Base mainnet. It returns a signed ALLOW/BLOCK verdict paid over x402 from the agent's wallet. The provider pins the offer before signing, pays the QEDFY enclave directly, signs the payment authorization once and only re-sends that same signed payment while the node is settling, does not follow redirects, verifies the Ed25519 receipt offline, and fails closed.
