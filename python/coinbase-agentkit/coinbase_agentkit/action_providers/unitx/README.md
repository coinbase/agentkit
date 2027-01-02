# UnitX Action Provider

This directory contains the **UnitXActionProvider** implementation, providing zero-API-key, read-only actions for quantitative trading verification and Base Mainnet programmable US stock proofs ([UnitX Capabilities](https://unitxfi.com/capabilities)):

- `verify_python_strategy`: Zero-DSL 3-stage Python trading strategy verifier (`L1` lookahead check, `L2` 6-frame toxic market fuzz, `L3` live Hyperliquid candles under mandatory `>=15bps` friction).
- `prove_base_stock_portfolio`: 3-stage verifiable Base Mainnet (`chain_id: 8453`, `0bps` protocol fee) B20 tokenized US stock (`NVDAc`, `TSLAc`, `AAPLc`) portfolio proofs.
- `audit_hyperliquid_wallet`: Public `0x` wallet 90-day PnL and fee-drag forensic audit.
- `scan_polymarket_dislocations`: Live Polymarket CLOB V2 bundle discrepancy scanner.
