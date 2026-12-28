---
"@coinbase/agentkit": minor
---

Added opt-in support for the x402 `upto` payment scheme alongside `exact` in `X402ActionProvider` on EVM wallets, registering `UptoEvmScheme` when `allowUptoScheme: true` (or `X402_ALLOW_UPTO_SCHEME="true"`; defaults to `false`), keeping `upto` disabled on non-EVM wallets such as SVM, displaying `upto` amounts as ceilings (`up to ...`), and validating Permit2 `permit2Authorization` payloads before paid retries.
