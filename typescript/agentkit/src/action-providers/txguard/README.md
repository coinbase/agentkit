# TxGuard Action Provider

The `TxGuardActionProvider` lets an agent check transactions, tokens, addresses and EIP-712 typed data with [TxGuard](https://txguard.app) before signing. It returns `ALLOW`, `WARN` or `BLOCK`, together with risk information. Only approved safety fields are returned, with sanitized and length-limited strings and a maximum API response size of 128 KiB. Treat returned metadata as untrusted data.

## Usage

```typescript
import { AgentKit, txGuardActionProvider } from "@coinbase/agentkit";

const agentkit = await AgentKit.from({
  walletProvider,
  actionProviders: [txGuardActionProvider()],
});
```

By default, all actions are read-only and use the free API without an API key. The chain and sender are inferred from the agent's wallet.

## Actions

| Action | Description |
| --- | --- |
| `preflight_tx` | Simulates an unsigned EVM transaction or a base64-encoded serialized Solana transaction. |
| `check_token` | Screens an ERC-20 or Solana token for honeypots, taxes and administrative controls. |
| `check_typed_data` | Screens EIP-712 typed data, passed as a JSON string, such as Permit or Permit2 approvals. |
| `check_address` | Screens a recipient, spender or contract address. |
| `wallet_guard` | Checks an EVM transaction against a developer-configured policy. |
| `safe_send_transaction` | Optional. Simulates an EVM transaction and broadcasts it only if the verdict permits it. |

## Optional safe sending

```typescript
const provider = txGuardActionProvider({
  enableSafeSend: true,
  policyPreset: "strict",
});
```

`safe_send_transaction` always uses the wallet's current network and address. By default, it sends only on `ALLOW`. Setting `allowWarnings: true` also permits `WARN`; `BLOCK` never permits sending. Network errors, timeouts and invalid responses prevent sending. Agents cannot override these settings.

This action covers only transactions sent through it. It does not intercept transactions sent by other action providers. Simulation reflects the state at the time of the check and cannot guarantee the outcome of a later transaction.

## Configuration

| Option | Default | Description |
| --- | --- | --- |
| `baseUrl` | `https://txguard.app` | HTTPS API URL. HTTP is allowed for localhost. |
| `fetchImpl` | `fetch` | Custom fetch implementation. |
| `timeoutMs` | `15000` | Request timeout, up to 120000 ms. |
| `enableSafeSend` | `false` | Expose `safe_send_transaction` for EVM wallets. |
| `allowWarnings` | `false` | Allow safe sending on `WARN`. |
| `policyPreset` | undefined | `default`, `strict`, `defi` or `nft`, used by `wallet_guard`. |
| `policy` | undefined | Custom policy for `wallet_guard`. |
| `enablePaidReports` | `false` | Use paid detailed reports for all checks. |
| `paidFetch` | undefined | An x402-enabled fetch, for example from `@x402/fetch`. |
| `apiKey` | undefined | TxGuard credit pass key. Takes effect only when paid reports are enabled. |

Paid reports are optional and require an explicit developer opt-in. If both `paidFetch` and `apiKey` are set, the provider sends the key through `paidFetch`. For credit passes, configure only `apiKey`. If a paid request fails, the action returns an error and does not retry automatically.

## Supported networks

Base, Ethereum, Arbitrum, Optimism, Polygon, BNB Smart Chain, Avalanche, zkSync Era, Linea, Scroll, Gnosis, Unichain and Solana mainnets. Testnets are not supported.

## Privacy

The actions send the transaction, token, address or typed-data information being checked to the configured TxGuard API. They do not send private keys. Free checks do not send the credit pass key.
