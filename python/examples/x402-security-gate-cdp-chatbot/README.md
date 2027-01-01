# A.GRID Security Gate x402 Example (Coinbase AgentKit + CDP Wallet)

Demonstrates how a **Coinbase AgentKit** agent using `CdpEvmWalletProvider` and `x402_action_provider` can run a sub-5ms pre-sign security inspection (`$0.002` USDC on Base Mainnet) before executing on-chain actions — with **explicit spend caps and fail-closed `network`/`asset`/`pay_to` pinning**.

## Security & Spend-Control Highlights
- **Real AgentKit + CDP integration**: Uses `AgentKit`, `CdpEvmWalletProvider`, `wallet_action_provider`, `cdp_api_action_provider`, and `x402_action_provider`.
- **URL allowlisting & spend caps**: Configures `X402Config(registered_services=[...], allow_dynamic_service_registration=False, max_payment_usdc=0.002)` alongside a per-session USDC budget (`MAX_SESSION_SPEND_USDC`).
- **Fail-closed two-step x402 flow**:
  1. Verifies the out-of-band `/.well-known/x402-payto.json` manifest against the locally pinned recipient address.
  2. Probes `POST /api/v1/bazaar/inspect` via `make_http_request` to inspect the HTTP `402` challenge.
  3. Pins `scheme == "exact"`, `network == "eip155:8453"` (Base), `asset == "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"` (Base USDC), `pay_to`, and atomic `amount <= 2000` (`$0.002` USDC) before calling `retry_http_request_with_x402`. If any field drifts, execution aborts without signing.

## Prerequisites
Set the following environment variables (e.g. in `.env`):

```bash
CDP_API_KEY_ID=your-cdp-api-key-id
CDP_API_KEY_SECRET=your-cdp-api-key-secret
CDP_WALLET_SECRET=your-cdp-wallet-secret
NETWORK_ID=base-mainnet
MAX_SINGLE_TX_USDC=0.002
MAX_SESSION_SPEND_USDC=0.01
```

## Quick Start

```bash
pip install coinbase-agentkit python-dotenv requests
python main.py
```
