# QEDFY Action Provider

This directory contains the QEDFY action provider, which gives an agent a pre-execution solvency check before it sends a USDC payout on Base mainnet. Before a treasury payout, the agent gets a signed ALLOW/BLOCK verdict on whether the treasury stays at or above its floor. The agent pays 0.25 USDC per check over x402 from its own wallet and verifies the returned Ed25519 receipt offline.

## Directory Structure

```
qedfy/
├── constants.ts                 # Endpoints, Base/USDC/recipient pins, issuer key
├── fixtures/                    # A real receipt issued on Base mainnet, used in tests
├── qedfyActionProvider.test.ts  # Tests for the provider
├── qedfyActionProvider.ts       # Main provider
├── receipt.ts                   # Offline verification of M4CALL01 receipts and signed stats
├── index.ts                     # Main exports
├── README.md                    # Documentation
└── schemas.ts                   # Action schemas and config
```

## Actions

- `qedfy_status` (free): whether the service is open and the price per check. The node's stats are signature-checked against the pinned issuer key.
- `qedfy_max_safe_payout` (free, local): the largest payout that keeps `reserve - payout >= floor`. This is plain arithmetic, not a signed verdict.
- `qedfy_preflight_check` (0.25 USDC): a signed ALLOW/BLOCK verdict for `reserveUsdc`, `floorUsdc` and `payoutUsdc`. Returns `verdict`, `safeToExecute`, `receiptVerified`, `receiptSha256`, `receiptHex` and `paymentTx`.

## Safety

- Before anything is signed, the 402 offer must name Base mainnet (`eip155:8453`), USDC, the QEDFY treasury as recipient, and a price of at most 0.25 USDC. Otherwise the action returns without paying.
- Only that exact offer is signed (EIP-3009 `TransferWithAuthorization`), and paid requests do not follow redirects.
- **Signed once, never twice.** Paid checks go directly to the QEDFY enclave. If the node answers 202 (settling), 502/503/504 or the connection drops, the same signed payment is re-sent for up to 90 seconds. A USDC nonce settles at most once, so a retry cannot charge twice.
- The receipt must be signed by the pinned issuer key, name chain 8453, cover the exact request bytes, and name this wallet as payer and the paid amount. Only then can `safeToExecute` be `true`.
- Fail-closed: BLOCK, an unverifiable receipt or any error returns `safeToExecute: false`. If there is still no receipt, the result says the payment was signed once and that no new payment should be signed for that request.
- Amounts are decimal strings converted to integer USDC atoms, with no floating point.

## Configuration

```typescript
import { qedfyActionProvider } from "@coinbase/agentkit";

const provider = qedfyActionProvider({
  payUrl: "https://p8090.m357.opf-mainnet-rofl-35.rofl.app", // default: paid checks go to the enclave
  apiUrl: "https://api.qedfy.com", // default: free status reads
  maxPriceAtoms: 250000n, // default and maximum (0.25 USDC)
});
```

The wallet must be an EVM wallet on `base-mainnet` that holds a little USDC for fees.

## Network Support

Base mainnet only.

## Notes

- Service: https://qedfy.com
- Python variant: [`qedfy-agentkit`](https://pypi.org/project/qedfy-agentkit/) on PyPI
- ElizaOS plugin: [`@qedfy/plugin-qedfy`](https://www.npmjs.com/package/@qedfy/plugin-qedfy)
