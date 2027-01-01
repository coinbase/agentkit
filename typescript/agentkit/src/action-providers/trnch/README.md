# TRNCH Action Provider

Trade new Robinhood Chain tokens through [TRNCH](https://trnch.fun): a live feed of launches screened by TIA (rugs, honeypots, scam contracts, heavy sell taxes and copycats kept out) and the best route across nine routers. Non-custodial: every transaction is sent by your wallet.

## Actions

- `get_trnch_stats`: live numbers for the last 24 hours (tokens spotted, kept out, rugs detected, median detection delay)
- `get_trnch_heat`: the live feed of screened launches, each token as an opaque id
- `trnch_buy`: buy a token with USDG, best of nine routers
- `trnch_sell`: sell a percent of the balance of a token (by address) for USDG

## Configuration

```typescript
import { trnchActionProvider } from "@coinbase/agentkit";

const provider = trnchActionProvider(); // or trnchActionProvider({ apiKey: process.env.TRNCH_API_KEY })
```

Without an API key, one is created on first use by signing a message with the wallet (no funds move). The wallet needs 10 USDG or 0.004 ETH on Robinhood Chain.

## Checks before anything is signed or sent

- The registration message must match the expected text exactly (wallet, domain, chain, issued within 10 minutes), or nothing is signed.
- The swap contract and the approval spender must be in a closed list per router (`constants.ts`). No native value is ever sent.
- The approval must be on the token paid, for at most the amount asked. It is decoded, checked, and encoded locally.
- The approval and the swap are simulated with `eth_simulateV1`: the wallet must spend at most the amount asked and receive at least the quote minus slippage. If the simulation is unavailable, nothing is sent.
- The approval and swap receipts must be successful, or the action returns an error.

What still relies on the TRNCH API: the quote itself, the minimum encoded in the router calldata, and which token an opaque `tokenId` stands for. Pass `token` (an address) to fix the token bought.

## Network Support

Robinhood Chain (chainId 4663) only. Fee of 0.1% to 0.5% per swap, already deducted from the quotes. Docs: https://trnch.fun/bot
