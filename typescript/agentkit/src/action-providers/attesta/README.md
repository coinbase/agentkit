# Attesta Action Provider

This directory contains the Attesta action provider. [Attesta](https://www.attestagpu.xyz) rents GPU time (H100, H200) paid in USDG and has every rental judged by an onchain verifier, AttestaRegistry on Robinhood Chain (`0xB2c9002fC057d5A7499b7402dB18DB44440b73C0`, chain id 4663): the provider and the buyer commit and reveal usage reports and the registry finalizes a verdict.

## Directory Structure

```
attesta/
├── attestaActionProvider.test.ts # Tests for the provider
├── attestaActionProvider.ts      # Main provider with Attesta API functionality
├── constants.ts                  # API URL and registry address
├── index.ts                      # Main exports
├── README.md                     # Documentation
└── schemas.ts                    # Attesta action schemas
```

## Actions

- `attesta_get_verdict`: one rental's verdict (Match, Mismatch or Insufficient Evidence), with per-field results and the finalizing transaction. No key needed.
- `attesta_list_verdicts`: recent finalized verdicts, filtered by GPU or provider node. No key needed.
- `attesta_quote`: a 60-second quote in USDG for 1-8 GPUs. No key needed.
- `attesta_rent`: two calls. The first returns a spend preview; the second (with `confirm: true` and the preview id) launches the job and returns the unsigned payment transactions. The wallet signs only Attesta's sign-in message; the action never sends a transaction.

## Configuration

```typescript
import { attestaActionProvider } from "@coinbase/agentkit";

attestaActionProvider(); // or attestaActionProvider({ apiKey: "atk_...", apiUrl: "https://api.attestagpu.xyz" })
```

## Network Support

All networks: the actions call Attesta's REST API, and renting signs a plain message.

## Notes

API reference: https://www.attestagpu.xyz/llms.txt
