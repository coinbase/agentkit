# SafeToCall Action Provider

This directory contains the **SafeToCallActionProvider** implementation, which checks an EVM smart contract with the [SafeToCall](https://safetocall.xyz) API before a transaction is sent to it.

The check is read-only. It reports:

- whether the contract's code changed recently (for example a proxy upgrade), with block and transaction
- whether a timelock change is queued against the contract, and when it can execute
- who can change the contract (a single key, a multisig with its threshold, or a timelock with its delay)

Each answer (schema `safetocall/v0.2`) has a verdict (`no_flags_found`, `caution` or `stop`), a short `reason`, the block checked (`checked_at_block`), evidence links (`evidence`: `{label, what, url}` with `label === what`, block explorer), `unknowns` (`{field, reason}` for facts that could not be determined), `not_checked` (what the answer did not check; never empty) and an EIP-191 `signature` block (`{scheme, signer, message, signature, verify}`; check it with `GET /v1/verify?message=..&signature=..` or `POST /v1/verify` with the whole answer).

Any other verdict value (including the word `safe`), a missing verdict, or an answer without a non-empty `not_checked` list has no usable verdict: `verdict` is `null`, an unrecognized server value is kept in `verdict_as_returned`, and `malformed` says what was missing. It is never reported as `no_flags_found`. A token answer is `no_flags_found` only when `token.checks_passed` is true.

Decide on `verdict` only: `reason` and `verdict_signals` are texts for people and can be reworded (for example the token texts "token: not all token checks passed - deep check recommended: ...", "liquidity owner not determined (...)" and "liquidity is not locked - normal for large tokens", all `caution`).

`no_flags_found` means none of the listed checks raised a warning signal. It is not an audit, and SafeToCall is not a phishing, malware or scam scanner. It complements those tools: they answer "is this address malicious", SafeToCall answers "did this contract change, is a change queued, and who can change it".

## Directory Structure

```
safetocall/
├── safetocallActionProvider.ts       # Main provider
├── safetocallActionProvider.test.ts  # Provider tests
├── constants.ts                      # API URL, defaults, verdict meanings
├── schemas.ts                        # Action input schema
├── types.ts                          # Answer and config types
├── utils.ts                          # Verdict check, 402 parsing, formatting
├── utils.test.ts                     # Utility tests
├── example_answer_v0_2.json          # The service's signed example answer (test fixture)
├── index.ts                          # Main exports
└── README.md                         # This file
```

## Actions

- `check_contract_before_send`: Checks one contract.
  - `address` (required): the contract address
  - `chainId` (optional): EVM chain id; when omitted, the chain id of the connected wallet's network is used. Chains supported by the API at the time of writing: 1, 8453, 42161, 10, 137, 56. Other chain ids return HTTP 400 (not charged).
  - `days` (optional): look-back window for recent code changes, 1-365 (server default 7)

## Payment

The API is paid per call over [x402](https://x402.org) (USDC; 0.02 USDC per check at the time of writing). Input errors (HTTP 400) and data lookup failures (HTTP 503) are not charged.

By default the provider does not pay: when the API answers HTTP 402, the action returns the payment requirements as data (no verdict, nothing charged). Payment options:

```typescript
import { safeToCallActionProvider } from "@coinbase/agentkit";

// 1. Pay from the agent wallet over x402 (same client pattern as the x402 action provider:
//    spend cap enforced per payment, only payment options on the wallet's own network).
safeToCallActionProvider({ payWithWallet: true, maxPaymentUsdc: 0.05 });

// 2. Daily free tier: the wallet signs "SafeToCall free tier|<address>|<YYYY-MM-DD>" (EIP-191, no funds move)
//    once per UTC day; the signature is sent in the X-SafeToCall-Free header. Needs an EOA-style signature.
safeToCallActionProvider({ useFreeTier: true });

// 3. Bring your own x402-capable fetch (for example built with wrapFetchWithPayment from @x402/fetch).
safeToCallActionProvider({ fetch: myPayingFetch });
```

Options can be combined (for example free tier first, then wallet payment once the free calls are used).

## Configuration

| Option | Default | Description |
| --- | --- | --- |
| `apiBaseUrl` | `SAFETOCALL_API_URL` env var, then `https://safetocall.xyz` | API base URL |
| `payWithWallet` | `false` | Pay each call from the agent wallet over x402 |
| `maxPaymentUsdc` | `0.05` | Per-call payment cap when `payWithWallet` is true |
| `useFreeTier` | `false` | Sign and send the daily free-tier header |
| `fetch` | global `fetch` | Custom fetch implementation |
| `timeoutMs` | `30000` | Request timeout. A timeout returns an error without a verdict |

Response time: a contract the service has already seen or watches is answered with a warm p95 under 2 s; a brand-new contract or token can take up to ~25 s (cold p95 under 25 s). Keep `timeoutMs` at 30000 or more for full answers.

## Network Support

EVM networks. The checked chain can differ from the wallet's network (pass `chainId`). Paying with `payWithWallet` only works when the wallet is on a network listed in the 402 payment requirements.

## Limits

- Not an audit; logic bugs, phishing and malicious tokens are out of scope.
- Unknown facts are returned as `null` with a reason in `unknowns`.
- The verdict covers the checks listed in the answer at the block shown in `checked_at_block`.
