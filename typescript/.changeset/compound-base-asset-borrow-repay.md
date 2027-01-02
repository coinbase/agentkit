---
"@coinbase/agentkit": patch
---

Fixed the Compound `borrow` and `repay` actions accepting an asset that is not the market's base asset. `repay` with `weth` supplied WETH as collateral and reported "Repaid" while the USDC debt stayed open, and `borrow` with `weth` borrowed USDC. Both actions now return an error before any approval or transaction.
