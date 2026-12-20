# A.GRID Security Gate & CleanWeb x402 Example (AgentKit Python)

Demonstrates how a Coinbase AgentKit agent can pay per call in **USDC across Base (`eip155:8453`), Polygon (`eip155:137`), Arbitrum (`eip155:42161`), and Solana (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`)** via `x402` v2 before executing on-chain actions:

- **A.GRID Security Gate (`$0.002` USDC)**: Sub-5ms prompt injection, secret leak, and Python AST safety guardrails.
- **x402 CleanWeb (`$0.001` USDC)**: Strips ads and indirect prompt injections from URLs into LLM-ready Markdown.
- **EUDR Compliance (`$0.005` USDC)** & **Critical Minerals Oracle (`$0.005` USDC)**: Regulatory & supply-chain provenance oracles.

## Quick Start
```bash
pip install x402 eth-account python-dotenv
python main.py
```
