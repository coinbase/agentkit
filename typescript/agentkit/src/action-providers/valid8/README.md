# Valid8 Action Provider

This directory contains the **Valid8ActionProvider** implementation, which provides read-only actions to read Valid8 decision surfaces and verify Valid8 signed Ed25519 decision proofs before an agent pays an x402 endpoint.

Valid8 is a pre-settlement authorization and decision layer for x402 agent payments. This provider never signs, never pays, and never touches the wallet. It sends read-only HTTPS calls.

## Directory Structure

```
valid8/
├── constants.ts                    # API paths, limits, and other constants
├── index.ts                        # Main exports
├── README.md                       # Documentation
├── schemas.ts                      # Valid8 action schemas
├── utils.ts                        # Fetch, decoding, and sanitization helpers
├── valid8ActionProvider.ts         # Main provider with Valid8 actions
└── valid8ActionProvider.test.ts    # Tests for the provider
```

## Actions

- `valid8_precheck_counterparty`: Ask Valid8 for a pre-payment counterparty decision for an https merchant endpoint and a Base payment recipient.
- `valid8_authorize_intent`: Ask Valid8 to authorize a payment intent and return a signed Ed25519 liability artifact with decision ALLOW, HOLD, or DENY when the paid call returns a result.
- `valid8_verify_proof`: Verify a Valid8 signed liability artifact, an EIP-712 ClearancePass, or a valid8.quorum.v1 witness bundle. This action is free.
- `valid8_list_witnesses`: Read the live Valid8 witness directory for valid8.quorum.v1, including the live threshold and active witness public keys. This action is free.
- `valid8_get_quorum_bundle`: Read a valid8.quorum.v1 witness bundle by decision id. This action is free.
- `valid8_get_signing_keys`: Read the Valid8 Ed25519 public signing keys (JWKS) and the published clearance intent-binding policy. This action is free.

## Usage

```typescript
import { AgentKit } from "@coinbase/agentkit";
import { valid8ActionProvider } from "@coinbase/agentkit";

const agentKit = await AgentKit.from({
  walletProvider,
  actionProviders: [valid8ActionProvider()],
});
```

## Recommended Order with the x402 Action Provider

The Valid8 provider sits beside the x402 action provider. Compose them through action descriptions:

1. Call `make_http_request` from `x402ActionProvider` against the seller endpoint.
2. If the seller returns 402, call a Valid8 check, such as `valid8_authorize_intent`, with the seller host, resource, `payTo`, and maximum amount.
3. If Valid8 returns a signed `liabilityArtifact`, call `valid8_verify_proof` with that artifact.
4. Review the decision and verification result, then call `retry_http_request_with_x402` if the developer's own policy allows payment.

## Paid and Free Endpoints

The `valid8_precheck_counterparty` and `valid8_authorize_intent` endpoints are paid per call over x402. This provider never pays and never signs. When the endpoint requires payment, the action returns a `payment_required` result with the decoded payment options. To obtain the paid result, the developer can register the Valid8 URL in `x402ActionProvider` `registeredServices` and call it with `make_http_request` and `retry_http_request_with_x402`.

The verification actions (`valid8_verify_proof`, `valid8_list_witnesses`, `valid8_get_quorum_bundle`, and `valid8_get_signing_keys`) are free.

## Results Are Observations

All Valid8 results are observations for the developer's own policy. A decision is not an approval to pay. When `valid8_verify_proof` returns `valid` as `false`, the proof must not be relied on.

## Links

- [Valid8](https://quicksilveralgo.com/valid8)
- [valid8tion-x402](https://github.com/TyFuGotchu/valid8tion-x402)
