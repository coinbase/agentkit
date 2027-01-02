# ResolvaX Action Provider

This directory contains the **ResolvaXActionProvider** implementation, which provides actions for deterministic symbolic mathematics, financial calculations, LaTeX conversion, exercise generation, algebraic answer evaluation, and mathematical OCR via the **ResolvaX** M2M API settled in **USDC on Base** (`x402`).

## Directory Structure

```
resolvax/
├── __init__.py                    # Package docstring
├── constants.py                   # API defaults, USDC addresses, allowlists, caps
├── resolvax_action_provider.py    # Main provider implementation
├── schemas.py                     # Pydantic input schemas
└── README.md                      # This file

# From python/coinbase-agentkit/
tests/action_providers/resolvax/
├── __init__.py
├── conftest.py                         # Test fixtures
└── test_resolvax_action_provider.py    # Unit tests
```

## Actions

- `solve_math`: Solve algebraic equations, polynomials, derivatives, integrals, or simplify expressions (`0.001 USDC`)
- `convert_latex`: Convert mathematical text and formulas into canonical LaTeX (`0.001 USDC`)
- `calculate_finance`: Compute compound/simple interest, Price/SAC amortization schedules, NPV, and IRR (`0.001 USDC`)
- `generate_exercise`: Generate structured mathematics exercises with answer keys (`0.005 USDC`)
- `evaluate_math`: Evaluate algebraic equivalence between a candidate answer and an expected answer (`0.005 USDC`)
- `ocr_math`: Transcribe mathematical formulas from Base64 images into LaTeX (`0.010 USDC`)

## Security & Payment Safety

- **Two-step HTTP 402 flow & explicit opt-in**: Requests first perform a pre-flight HTTP POST without spending funds. If HTTP 402 is returned, payment terms (`network`, Base USDC `token_contract`, pinned `recipient_address`, and `max_payment_usdc` cap) are validated, and `confirm_payment=True` (or `auto_approve_payment=True`) is required before sending USDC.
- **Receipt verification**: On-chain USDC transfers require `receipt["status"] == 1` before retrying the paid request.
- **HTTP & prompt-injection hardening**: Enforces `https://` `base_url`, sets `allow_redirects=False`, filters responses to allowlisted fields, enforces a response size cap, and strips control/bidi/zero-width Unicode characters.

## Configuration

- `RESOLVAX_API_URL` (optional): Overrides the default HTTPS API base URL (`https://resolvax.com.br/api/v1/agent`). Must use `https://`.

## Network Support

The ResolvaX action provider supports EVM networks where USDC settlement is configured:

- `base-mainnet`
- `base-sepolia`
