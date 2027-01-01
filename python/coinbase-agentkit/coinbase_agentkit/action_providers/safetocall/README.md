# SafeToCall Action Provider

This directory contains the **SafeToCallActionProvider** implementation, which checks an EVM smart contract with the [SafeToCall](https://safetocall.xyz) API before a transaction is sent to it.

The check is read-only. It reports whether the contract's code changed recently (for example a proxy upgrade), whether a timelock change is queued against it and when it can execute, and who can change it (a single key, a multisig with its threshold, or a timelock with its delay).

Each answer (schema `safetocall/v0.2`) has a `verdict` (`no_flags_found`, `caution` or `stop`), a short `reason`, the block checked (`checked_at_block`), `evidence` links (`{label, what, url}`, `label == what`), `verdict_signals`, `unknowns` (`{field, reason}`: facts that could not be determined) and `not_checked` (what the answer did not check; mandatory and never empty). `no_flags_found` means none of the listed checks raised a warning signal; it is not an audit, and SafeToCall is not a phishing, malware or scam scanner.

The answer is treated as untrusted input before it reaches the agent:

- Only an allowlist of fields is shown, each checked by type or format. All other fields are dropped, and texts are stripped of control, bidi and zero-width characters and cut to a maximum length.
- Nothing is dropped silently. `omitted` counts dropped fields, unusable values (shown as `null`), and cleaned or shortened texts; a shortened list has the number of missing items next to it (`not_checked_omitted`, `unknowns_omitted`, `verdict_signals_omitted`, `evidence_truncated`, ...). Evidence links that are not well-formed `https://` URLs become `null` and are counted in `evidence_links_removed`.
- `verdict` is matched exactly, before any cleaning. It is `null` when the value is not one of the three, when `reason` or `not_checked` is missing or has no readable text, when a section the verdict rests on has the wrong type, when the answer names another address or chain than requested, and for `no_flags_found` on an unfinished check (`complete` is not true) or on a token without `token.checks_passed: true`. The server value is then kept in `verdict_as_returned`, and `malformed` says why. It is never reported as `no_flags_found`.
- `signature` = `{scheme: "EIP-191 personal_sign", signer, message, signature, verify}`. To check it, recover the signer of `message` and compare it with the address at `GET /v1/signer`. The signature covers the service's full answer; the action output is a cleaned subset of it, so the output itself cannot be posted to `/v1/verify`. The provider does not verify the signature.
- `billing.tier` is `x402`, `free` or `internal`. There is no `deep` option (not offered by the public API).
- Decide on `verdict` only. `reason` and `verdict_signals` are texts for people and can be reworded (for example the token texts "token: not all token checks passed - deep check recommended: ...", "liquidity owner not determined (...)" and "liquidity is not locked - normal for large tokens", all `caution`).

## Directory Structure

```
safetocall/
├── safetocall_action_provider.py    # Main provider
├── answer_fields.py                 # Allowlist of the action output
├── constants.py                     # API URL, defaults, limits, pinned payment, verdict meanings
├── sanitize.py                      # Typed and bounded reading of untrusted values
├── schemas.py                       # Input schema and SafeToCallConfig
├── transport.py                     # https check, no redirects, size limits, payment pinning
├── utils.py                         # Verdict check (fail closed), 402 parsing, formatting
├── __init__.py                      # Main exports
└── README.md                        # This file

# From python/coinbase-agentkit/
tests/action_providers/safetocall/
├── fixtures/example_answer_v0_2.json   # signed example answer of the service
├── test_safetocall_action_provider.py
└── test_safetocall_security.py         # hostile-server tests
```

## Actions

- `check_contract_before_send`: Checks one contract.
  - `address` (required): the contract address
  - `chain_id` (optional): EVM chain id; when omitted, the chain id of the connected wallet's network is used. Chains supported by the API at the time of writing: 1, 8453, 42161, 10, 137, 56.
  - `days` (optional): look-back window for recent code changes, 1-365 (server default 7)

## Payment

The API is paid per call over x402 (USDC; 0.02 USDC per check at the time of writing). HTTP 400 and 503 answers are not charged. By default the provider does not pay: an HTTP 402 answer is returned as data (payment options, no verdict).

```python
from coinbase_agentkit.action_providers.safetocall import SafeToCallConfig, safetocall_action_provider

# Pay from the agent wallet over x402 (spend cap per payment, only USDC on Base to SafeToCall)
safetocall_action_provider(SafeToCallConfig(pay_with_wallet=True, max_payment_usdc=0.05))

# Daily free tier: the wallet signs "SafeToCall free tier|<address>|<YYYY-MM-DD>" (EIP-191) once per UTC day
safetocall_action_provider(SafeToCallConfig(use_free_tier=True))
```

With `pay_with_wallet`, asset, recipient, network and scheme are constants of this provider and are never taken from the 402 answer: scheme `exact` (a plain USDC transfer authorization) on Base (`eip155:8453`), asset `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, recipient `0x00c8dB9fa4CD4775CfB7B8A0EEec28e9e714574d`. This also holds with a custom `api_base_url`. If no payment option matches, nothing is signed and the action returns an error. A custom `session` that pays by itself is not pinned by this provider.

| Option | Default | Description |
| --- | --- | --- |
| `api_base_url` | `SAFETOCALL_API_URL` env var, then `https://safetocall.xyz` | API base URL. Must start with `https://` and have no credentials, query or fragment; the constructor raises `ValueError` otherwise |
| `pay_with_wallet` | `False` | Pay each call from the agent wallet over x402 |
| `max_payment_usdc` | `0.05` | Per-call payment cap |
| `use_free_tier` | `False` | Sign and send the daily free-tier header (needs an EOA-style signature) |
| `session` | `requests` | Custom requests-compatible session (called with `allow_redirects=False` and `stream=True`) |
| `timeout_seconds` | `30` | Request timeout. A timeout returns an error without a verdict |

Redirects are never followed, for any request: a redirect is an error without a verdict, so the signed free-tier header and payments stay with the configured host. Responses over 1 MiB are not read to the end and give an error without a verdict.

Response time: a contract the service has already seen or watches is answered with a warm p95 under 2 s; a brand-new contract or token can take up to ~25 s (cold p95 under 25 s). Keep `timeout_seconds` at 30 or more for full answers.

## Network Support

EVM networks. The checked chain can differ from the wallet's network (pass `chain_id`). Paying with `pay_with_wallet` only works when the wallet is on Base mainnet.
