# OursMeme Action Provider

This directory contains the **OursMemeActionProvider** implementation, enabling AgentKit EVM agents on **BNB Smart Chain** (`chainId: 56` and Testnet `chainId: 97`) to discover and trade Pyth-powered perpetual markets and provide zero-lockup liquidity on [OursMeme](https://ours.meme).

## Supported Protocol Features

- **11 Pyth Network Real-Time Feeds**: `BTC`, `ETH`, `XAU` (24/7 Gold), `XAG` (24/7 Silver), `BNB`, `SOL`, `XRP`, `DOGE`, `HYPE`, `TRX`, `PYTH`
- **OI-Balancing Fee Schedule**: `0.02%` (`2 bps`) when opening on the minority open-interest side or closing on the majority side (`0.035%` standard fee, `0%` profit haircut)
- **Zero-Lockup Liquidity Pools**: `0` lockup for all LPs across isolated `GM` pools and shared `MLV` vaults
- **Non-Custodial Unsigned Calldata**: Supports `dry_run=True` for inspecting unsigned EVM calldata steps before signing

## Actions

- `list_markets`: List active perpetual markets with OI-skew `2 bps` fee hints and hourly funding rates
- `get_market_quote`: Fetch market contract addresses, parameters, and live Pyth on-chain bid/ask quote
- `get_account`: Inspect open positions, LP vault shares, and Coin-Days USDC dividends
- `open_position`: Open a long or short perpetual position (or preview calldata in `dry_run` mode)
- `close_position`: Close an existing full or partial perpetual position
- `deposit_lp`: Deposit USDC or tokens into a zero-lockup `GM`/`MLV` liquidity pool
