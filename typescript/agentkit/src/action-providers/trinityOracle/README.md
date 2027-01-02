# Trinity Cosmic Oracle Action Provider

This directory contains the **TrinityOracleActionProvider**, which lets an agent request and read verifiable random numbers from the [Trinity Cosmic Oracle](https://trinityoracle.dev) on Base and Arbitrum One.

Each draw is locked to a future public [drand quicknet](https://drand.love) round, so nobody, including the oracle operator, can know or choose the result in advance. The price is a flat 2.50 USD per request, paid here in ETH.

## Directory Structure

```
trinityOracle/
├── trinityOracleActionProvider.ts         # Main provider
├── trinityOracleActionProvider.test.ts    # Tests
├── constants.ts                           # Contract address, terms hash and ABI
├── schemas.ts                             # Action schemas
├── index.ts                               # Main exports
└── README.md                              # This file
```

## Actions

- `get_trinity_oracle_info`: read the current price and whether requests are accepted (no transaction)
- `request_trinity_randomness`: pay about 2.50 USD in ETH for one random number; returns a `requestId`
- `get_trinity_randomness_result`: read a request; returns the random value only once it is final
- `claim_trinity_refund`: get the fee back if a request was not delivered within its 17-minute deadline

## Timing

Results usually arrive 2-3 minutes after payment and become final after a 5-minute challenge window. There is no callback: the agent checks back with `get_trinity_randomness_result`.

## Network Support

- Base mainnet (`base-mainnet`)
- Arbitrum One (`arbitrum-mainnet`)

The service contract is `0xf6D7335C95239DD697518e575cb0caFD5560099c` on both networks, with verified source on BaseScan, Arbiscan and Sourcify.

## Notes

- `request_trinity_randomness` spends money. It sends the quoted ETH fee plus a 2% buffer for price movement; any overpayment stays as withdrawable credit on the contract.
- More information: [trinityoracle.dev](https://trinityoracle.dev) and the [Solidity starter kit](https://github.com/Trinity-Cosmic-Oracle/trinity-cosmic-oracle).
