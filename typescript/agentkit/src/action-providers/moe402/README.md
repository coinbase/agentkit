# MoE402 Verdict Action Provider

This directory contains the **MoE402ActionProvider** implementation, which gives AgentKit agents a fail-closed pre-trade and MCP Flight Recorder guardrail backed by verifiable on-chain `1.3 KB` Int8 smart-contract neural nets, SHA-256 weight-pinned 20 KB molecules, and hybrid EIP-712 + NIST FIPS 204 ML-DSA-65 receipts.

## Actions

- **`check_pre_trade_verdict`**: Screens Base & Solana tokens and transaction calldata (Permit2 unlimited approvals, honeypots, rugs) before signing.
- **`check_agent_action_verdict`**: Flight Recorder check for untrusted MCP tool calls, external prompts, and invoice payee swaps.
- **`get_verdict_demo`**: Free (`$0.00`, no wallet required) interactive demo scenarios (`clean-swap`, `permit2-drainer`, `poisoned-mcp-invoice`, `low-liquidity-token`) with optional `tamperTest` verification.

## Pricing & Verification

- **x402 v2 (`eip155:8453`):** `$0.01` USDC per live verdict; **`$0.00` charged on `ABSTAIN`** or error.
- **Free Trial:** 25 free calls per wallet (pass `payer`), or 500 free calls + 2% lifetime USDC rev share via `partnerRef`.
- **Base `MoE402ReceiptVerifier`:** `0xf7C83aa052930db14582d6cf69D3423B72DCce11`
- **Interactive UI & Tamper Test:** https://moe402.com/verdict
- **Standalone MIT SDK:** `@moe402/verdict-guard` (https://www.npmjs.com/package/@moe402/verdict-guard)
- **Zero-Key MCP Server (32 tools):** `https://moe402.com/api/mcp`

*Risk signal, not financial or security advice.*
