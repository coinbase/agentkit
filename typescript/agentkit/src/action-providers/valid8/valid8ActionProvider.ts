import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import {
  AuthorizeIntentSchema,
  GetQuorumBundleSchema,
  PrecheckCounterpartySchema,
  Valid8EmptySchema,
  VerifyProofSchema,
} from "./schemas";
import { VALID8_PATHS } from "./constants";
import {
  Valid8FetchResult,
  fetchErrorToAgent,
  fetchValid8Json,
  httpStatusToAgent,
  isRecord,
  localActionError,
  localError,
  ownValue,
  summarizePaymentRequired,
  toAgentJson,
  unexpectedResponse,
} from "./utils";
import {
  AuthorizeProofExtras,
  mapAuthorizeIntent,
  mapClearancePolicy,
  mapJwks,
  mapListWitnesses,
  mapPrecheckCounterparty,
  mapQuorumBundle,
  mapVerificationSummary,
} from "./output";
import {
  LiabilityVerificationResult,
  fetchJwksDocument,
  verifyClearancePassLocal,
  verifyLiabilityArtifactLocal,
  verifyQuorumBundleLocal,
} from "./verify";

/**
 * Converts a signed key document response into a result part
 *
 * @param result - The fetch result for the document
 * @param mapper - The allowlist mapper for the document
 * @returns The mapped document or a structured error for that part
 */
const keyDocumentToAgent = (
  result: Valid8FetchResult,
  mapper: (raw: unknown) => Record<string, unknown> | undefined,
): unknown => {
  if (result.error !== null) {
    return {
      error: result.error,
      message: fetchErrorToAgent(result.error).message,
    };
  }

  if (result.status === 200) {
    const mapped = mapper(result.json);
    if (mapped !== undefined) {
      return mapped;
    }
    return unexpectedResponse(200);
  }

  return {
    error: `http_${result.status}`,
    httpStatus: result.status,
    message: "Valid8 returned an HTTP error.",
  };
};

/**
 * Builds the allowlisted verification summary for an authorize intent artifact
 *
 * @param result - The local liability verification result
 * @returns A local verification summary
 */
const liabilitySummary = (result: LiabilityVerificationResult): Record<string, unknown> => {
  const summary: Record<string, unknown> = {
    valid: result.valid,
    signatureValid: result.signatureValid,
    signerRecognized: result.signerRecognized,
    expired: result.expired,
  };
  if (result.decision !== null) {
    summary.decision = result.decision;
  }
  if (result.intent !== null) {
    summary.intent = result.intent;
  }
  if (result.evidenceDigest !== null) {
    summary.evidenceDigest = result.evidenceDigest;
  }
  if (result.keyId !== null) {
    summary.keyId = result.keyId;
  }
  if (result.error !== undefined) {
    summary.error = result.error;
  }
  return mapVerificationSummary(summary) ?? { valid: false, error: "verification_failed" };
};

/**
 * Verifies proof objects for an authorize intent response before they are returned
 *
 * @param raw - The untrusted authorize intent response
 * @returns The verified proof fields for the mapper
 */
const prepareAuthorizeProofs = async (
  raw: Record<string, unknown>,
): Promise<AuthorizeProofExtras> => {
  const extras: AuthorizeProofExtras = {
    liabilityPresent: false,
    liabilityArtifact: null,
    liabilityVerification: null,
    onchainPassPresent: false,
    onchainPass: null,
    onchainPassVerification: null,
  };

  if (Object.prototype.hasOwnProperty.call(raw, "liabilityArtifact")) {
    extras.liabilityPresent = true;
    const rawArtifact = ownValue(raw, "liabilityArtifact");
    if (rawArtifact !== null) {
      const jwks = await fetchJwksDocument();
      const verified = await verifyLiabilityArtifactLocal(rawArtifact, jwks);
      extras.liabilityArtifact = verified.artifact;
      extras.liabilityVerification = liabilitySummary(verified.result);
    }
  }

  if (Object.prototype.hasOwnProperty.call(raw, "onchainPass")) {
    extras.onchainPassPresent = true;
    const rawPass = ownValue(raw, "onchainPass");
    if (rawPass !== null) {
      const verified = await verifyClearancePassLocal(rawPass);
      extras.onchainPass = verified.pass;
      const summary: Record<string, unknown> = {
        valid: verified.result.valid,
        signatureValid: verified.result.signatureValid,
        signerRecognized: verified.result.signerRecognized,
        expired: verified.result.expired,
      };
      if (verified.result.error !== undefined) {
        summary.error = verified.result.error;
      }
      extras.onchainPassVerification = mapVerificationSummary(summary) ?? {
        valid: false,
        error: "verification_failed",
      };
    }
  }

  return extras;
};

/**
 * Builds the locally verified proof result for valid8_verify_proof
 *
 * @param args - The proof inputs
 * @returns The allowlisted local verification result
 */
const buildVerifyProofResult = async (
  args: z.infer<typeof VerifyProofSchema>,
): Promise<Record<string, unknown>> => {
  const hasLiability = args.liabilityArtifact !== null && args.liabilityArtifact !== undefined;
  const hasPass = args.onchainPass !== null && args.onchainPass !== undefined;
  const hasQuorum = args.quorumBundle !== null && args.quorumBundle !== undefined;
  const nowSec = Math.floor(Date.now() / 1000);

  const jwks = hasLiability || hasQuorum ? await fetchJwksDocument() : undefined;
  const liability = hasLiability
    ? await verifyLiabilityArtifactLocal(args.liabilityArtifact, jwks, nowSec)
    : null;
  const pass = hasPass ? await verifyClearancePassLocal(args.onchainPass, nowSec) : null;
  const quorum = hasQuorum ? await verifyQuorumBundleLocal(args.quorumBundle, jwks, nowSec) : null;

  const checks: Record<string, unknown> = {};
  if (liability !== null) {
    const result = liability.result;
    const check: Record<string, unknown> = {
      valid: result.valid,
      signatureValid: result.signatureValid,
      signerRecognized: result.signerRecognized,
      expired: result.expired,
      decision: result.decision,
      intent: result.intent,
      evidenceDigest: result.evidenceDigest,
      keyId: result.keyId,
    };
    if (result.error !== undefined) {
      check.error = result.error;
    }
    checks.liabilityArtifact = check;
  }
  if (pass !== null) {
    const result = pass.result;
    const check: Record<string, unknown> = {
      valid: result.valid,
      signatureValid: result.signatureValid,
      signerRecognized: result.signerRecognized,
      expired: result.expired,
    };
    if (result.error !== undefined) {
      check.error = result.error;
    }
    checks.onchainPass = check;
  }
  if (quorum !== null) {
    const check: Record<string, unknown> = {
      valid: quorum.valid,
      quorumMet: quorum.quorumMet,
      validSignaturesCount: quorum.validSignaturesCount,
      requiredThreshold: quorum.requiredThreshold,
      verifiedWitnessIds: quorum.verifiedWitnessIds,
      rejectedSignatures: quorum.rejectedSignatures,
      artifactValid: quorum.artifactValid,
      artifactSignatureValid: quorum.artifactSignatureValid,
      artifactExpired: quorum.artifactExpired,
    };
    if (quorum.error !== undefined) {
      check.error = quorum.error;
    }
    checks.quorumBundle = check;
  }

  const presentResults = [liability?.result, pass?.result, quorum].filter(
    item => item !== null && item !== undefined,
  ) as Array<{ valid: boolean }>;
  const valid = presentResults.length > 0 && presentResults.every(item => item.valid);

  const signatureValid =
    (liability === null || liability.result.signatureValid) &&
    (pass === null || pass.result.signatureValid) &&
    (quorum === null || quorum.artifactSignatureValid);
  const signerRecognized =
    (liability === null || liability.result.signerRecognized) &&
    (pass === null || pass.result.signerRecognized) &&
    (quorum === null || quorum.artifactSignerRecognized);
  const expired =
    (liability !== null && liability.result.expired) ||
    (pass !== null && pass.result.expired) ||
    (quorum !== null && quorum.artifactExpired);

  const artifactSource =
    liability !== null
      ? {
          decision: liability.result.decision,
          intent: liability.result.intent,
          evidenceDigest: liability.result.evidenceDigest,
          keyId: liability.result.keyId,
        }
      : quorum !== null
        ? {
            decision: quorum.artifactDecision,
            intent: quorum.artifactIntent,
            evidenceDigest: quorum.artifactEvidenceDigest,
            keyId: quorum.artifactKeyId,
          }
        : { decision: null, intent: null, evidenceDigest: null, keyId: null };

  const output: Record<string, unknown> = {
    verification: "local",
    valid,
    signatureValid,
    signerRecognized,
    expired,
    decision: artifactSource.decision,
    intent: artifactSource.intent,
    evidenceDigest: artifactSource.evidenceDigest,
    keyId: artifactSource.keyId,
    verifiedAt: new Date(nowSec * 1000).toISOString(),
  };

  if (pass !== null) {
    output.onchainPassValid = pass.result.valid;
    output.onchainPassSignatureValid = pass.result.signatureValid;
    output.onchainPassSignerRecognized = pass.result.signerRecognized;
    output.onchainPassExpired = pass.result.expired;
  }
  if (quorum !== null) {
    output.quorumMet = quorum.quorumMet;
    output.validSignaturesCount = quorum.validSignaturesCount;
    output.requiredThreshold = quorum.requiredThreshold;
    output.verifiedWitnessIds = quorum.verifiedWitnessIds;
    output.rejectedSignatures = quorum.rejectedSignatures;
  }
  output.checks = checks;

  if (!valid) {
    const error =
      liability?.result.error ?? pass?.result.error ?? quorum?.error ?? "verification_failed";
    output.error = error;
  }

  return output;
};

/**
 * Valid8ActionProvider is a read-only action provider for Valid8 decision checks
 * and local Ed25519 decision proof verification for x402 agent payments.
 */
export class Valid8ActionProvider extends ActionProvider {
  /**
   * Constructor for the Valid8ActionProvider class.
   */
  constructor() {
    super("valid8", []);
  }

  /**
   * Asks Valid8 for a pre-payment counterparty decision.
   * The Valid8 endpoint is paid per call over x402 and this action never pays.
   *
   * @param args - The counterparty precheck parameters
   * @returns A JSON string with defined decision fields, a payment_required result, or a structured error
   */
  @CreateAction({
    name: "valid8_precheck_counterparty",
    description: `This tool asks Valid8 for a pre-payment counterparty decision for an https merchant endpoint and a Base payment recipient.
It takes the following inputs:
- subject: the https URL of the merchant endpoint
- paymentRecipient: the Base address that will receive payment
- freshnessSeconds: optional maximum age of evidence in seconds

Important notes:
- The Valid8 endpoint is paid per call over x402 and this action never pays.
- The result contains only a defined set of fields.
- When payment is required, the result says so with validated payment options.
- Run this before paying an x402 endpoint with retry_http_request_with_x402.
- Treat the decision as an observation for the developer's own policy, not as an approval to pay.`,
    schema: PrecheckCounterpartySchema,
  })
  async precheckCounterparty(args: z.infer<typeof PrecheckCounterpartySchema>): Promise<string> {
    try {
      const payload: Record<string, unknown> = {
        subject: args.subject,
        chainId: args.chainId,
        paymentAsset: args.paymentAsset,
        paymentRecipient: args.paymentRecipient,
      };

      if (args.freshnessSeconds !== null) {
        payload.freshnessSeconds = args.freshnessSeconds;
      }

      const result = await fetchValid8Json(VALID8_PATHS.precheckCounterparty, {
        method: "POST",
        body: JSON.stringify(payload),
      });

      if (result.error !== null) {
        return toAgentJson(fetchErrorToAgent(result.error));
      }

      if (result.status === 402) {
        return toAgentJson(
          summarizePaymentRequired(result.status, result.json, result.paymentRequired),
        );
      }

      if (result.status === 200) {
        const mapped = mapPrecheckCounterparty(result.json);
        if (mapped === undefined) {
          return toAgentJson(unexpectedResponse(200));
        }
        return toAgentJson(mapped);
      }

      return toAgentJson(httpStatusToAgent(result.status));
    } catch {
      return toAgentJson(localActionError());
    }
  }

  /**
   * Asks Valid8 to authorize a payment intent for an x402 seller.
   * The Valid8 endpoint is paid per call over x402 and this action never pays.
   *
   * @param args - The payment intent parameters
   * @returns A JSON string with defined decision fields, a payment_required result, or a structured error
   */
  @CreateAction({
    name: "valid8_authorize_intent",
    description: `This tool asks Valid8 to authorize a payment intent for an x402 seller and returns a decision.
It takes the following inputs:
- expectedHost: the seller host
- resource: the https resource URI
- payTo: the payment recipient address
- maxAmount: the maximum amount in integer token base units as a decimal string
- network: optional CAIP-2 network identifier
- asset: optional payment asset identifier

Important notes:
- When the call is paid for, the result includes a signed Ed25519 liability artifact with decision ALLOW, HOLD, or DENY.
- The result contains only a defined set of fields.
- Returned liability and ClearancePass objects are verified locally in this process before they are returned.
- The Valid8 endpoint is paid per call over x402 and this action never pays.
- Run this after make_http_request returns a 402 from a seller and before retry_http_request_with_x402.
- Verify any returned liabilityArtifact with valid8_verify_proof.`,
    schema: AuthorizeIntentSchema,
  })
  async authorizeIntent(args: z.infer<typeof AuthorizeIntentSchema>): Promise<string> {
    try {
      const payload: Record<string, unknown> = {
        expectedHost: args.expectedHost,
        resource: args.resource,
        payTo: args.payTo,
        maxAmount: args.maxAmount,
      };

      if (args.network !== null) {
        payload.network = args.network;
      } else if (args.chainId !== null) {
        payload.chainId = args.chainId;
      }

      if (args.asset !== null) {
        payload.asset = args.asset;
      }

      if (args.paymentNonce !== null) {
        payload.paymentNonce = args.paymentNonce;
      }

      if (args.intentKey !== null) {
        payload.intentKey = args.intentKey;
      }

      const result = await fetchValid8Json(VALID8_PATHS.authorizeIntent, {
        method: "POST",
        body: JSON.stringify(payload),
      });

      if (result.error !== null) {
        return toAgentJson(fetchErrorToAgent(result.error));
      }

      if (result.status === 402) {
        return toAgentJson(
          summarizePaymentRequired(result.status, result.json, result.paymentRequired),
        );
      }

      if (result.status === 200) {
        if (!isRecord(result.json)) {
          return toAgentJson(unexpectedResponse(200));
        }
        const proofs = await prepareAuthorizeProofs(result.json);
        const mapped = mapAuthorizeIntent(result.json, proofs);
        if (mapped === undefined) {
          return toAgentJson(unexpectedResponse(200));
        }
        return toAgentJson(mapped);
      }

      return toAgentJson(httpStatusToAgent(result.status));
    } catch {
      return toAgentJson(localActionError());
    }
  }

  /**
   * Verifies a Valid8 signed liability artifact, an EIP-712 ClearancePass,
   * or a valid8.quorum.v1 witness bundle locally in this process.
   * The proof itself is not sent to Valid8. Public keys are fetched with a
   * free read-only HTTPS request.
   *
   * @param args - The proof objects to verify
   * @returns A JSON string with the local verification result or a structured error
   */
  @CreateAction({
    name: "valid8_verify_proof",
    description: `This tool verifies a Valid8 signed liability artifact, an EIP-712 ClearancePass, or a valid8.quorum.v1 witness bundle.
It takes the following inputs:
- liabilityArtifact: optional signed liability artifact object
- onchainPass: optional ClearancePass object
- quorumBundle: optional witness bundle object

Important notes:
- Signatures are checked locally in the agent process with Ed25519.
- Liability artifact keys are fetched over HTTPS from https://quicksilveralgo.com/.well-known/jwks.json.
- Quorum witness keys are fetched over HTTPS from https://quicksilveralgo.com/api/network/witnesses.
- ClearancePass signatures are checked locally against https://quicksilveralgo.com/.well-known/valid8-signers.json.
- The proof itself is not sent to Valid8. Because the public keys are fetched, this action makes a free read-only network request.
- The result contains only a defined set of fields.
- Returns verification "local", valid, signatureValid, signerRecognized, expired, decision, intent, evidenceDigest, keyId, and verifiedAt, plus per-proof fields when present.
- A valid signature on a HOLD or DENY decision is not an approval to pay. valid false means the proof must not be relied on.`,
    schema: VerifyProofSchema,
  })
  async verifyProof(args: z.infer<typeof VerifyProofSchema>): Promise<string> {
    try {
      const hasInput =
        (args.liabilityArtifact !== null && args.liabilityArtifact !== undefined) ||
        (args.onchainPass !== null && args.onchainPass !== undefined) ||
        (args.quorumBundle !== null && args.quorumBundle !== undefined);

      if (!hasInput) {
        return toAgentJson({
          status: "invalid_input",
          message: "Provide liabilityArtifact, onchainPass, or quorumBundle",
        });
      }

      return toAgentJson(await buildVerifyProofResult(args));
    } catch {
      return toAgentJson(localActionError());
    }
  }

  /**
   * Reads the live Valid8 witness directory for valid8.quorum.v1. This action is free.
   *
   * @param _args - No parameters
   * @returns A JSON string with defined witness fields or a structured error
   */
  @CreateAction({
    name: "valid8_list_witnesses",
    description: `This tool reads the live Valid8 witness directory for valid8.quorum.v1.
It takes no inputs.

Important notes:
- This endpoint is free.
- The result contains only a defined set of witness fields, including threshold, activeCount, voting, and active witness public keys.`,
    schema: Valid8EmptySchema,
  })
  async listWitnesses(_args: z.infer<typeof Valid8EmptySchema>): Promise<string> {
    try {
      const result = await fetchValid8Json(VALID8_PATHS.witnesses, { method: "GET" });

      if (result.error !== null) {
        return toAgentJson(fetchErrorToAgent(result.error));
      }

      if (result.status === 200) {
        const mapped = mapListWitnesses(result.json);
        if (mapped === undefined) {
          return toAgentJson(unexpectedResponse(200));
        }
        return toAgentJson(mapped);
      }

      return toAgentJson(httpStatusToAgent(result.status));
    } catch {
      return toAgentJson(localActionError());
    }
  }

  /**
   * Reads a valid8.quorum.v1 witness bundle by decision id. This action is free.
   *
   * @param args - The quorum bundle lookup parameters
   * @returns A JSON string with defined bundle fields, a not_found result, or a structured error
   */
  @CreateAction({
    name: "valid8_get_quorum_bundle",
    description: `This tool reads a valid8.quorum.v1 witness bundle from Valid8 by decision id.
It takes the following inputs:
- decisionId: the decision identifier

Important notes:
- This endpoint is free.
- The result contains only a defined set of bundle fields.
- Pass the returned bundle to valid8_verify_proof as quorumBundle.`,
    schema: GetQuorumBundleSchema,
  })
  async getQuorumBundle(args: z.infer<typeof GetQuorumBundleSchema>): Promise<string> {
    try {
      const path = `${VALID8_PATHS.quorum}${encodeURIComponent(args.decisionId)}`;
      const result = await fetchValid8Json(path, { method: "GET" });

      if (result.error !== null) {
        return toAgentJson(fetchErrorToAgent(result.error));
      }

      if (result.status === 404) {
        return toAgentJson({
          status: "not_found",
          error: "quorum_not_found",
          decisionId: args.decisionId,
        });
      }

      if (result.status === 200) {
        const mapped = mapQuorumBundle(result.json, args.decisionId);
        if (mapped.bundle === undefined) {
          return toAgentJson(
            localError(
              mapped.error ?? "unexpected_response",
              mapped.error === "unexpected_response"
                ? "Valid8 returned an unexpected response."
                : "Valid8 returned a quorum bundle that could not be accepted.",
            ),
          );
        }
        return toAgentJson(mapped.bundle);
      }

      return toAgentJson(httpStatusToAgent(result.status));
    } catch {
      return toAgentJson(localActionError());
    }
  }

  /**
   * Reads the Valid8 Ed25519 public signing keys and the published clearance
   * intent-binding policy. This action is free.
   *
   * @param _args - No parameters
   * @returns A JSON string with defined key and policy fields, or a partial result with an error part
   */
  @CreateAction({
    name: "valid8_get_signing_keys",
    description: `This tool reads the Valid8 Ed25519 public signing keys and the published clearance intent-binding policy.
It takes no inputs.

Important notes:
- This endpoint is free.
- Use these documents for independent verification.
- The result contains only a defined set of fields.`,
    schema: Valid8EmptySchema,
  })
  async getSigningKeys(_args: z.infer<typeof Valid8EmptySchema>): Promise<string> {
    try {
      const [jwksResult, policyResult] = await Promise.all([
        fetchValid8Json(VALID8_PATHS.jwks, { method: "GET" }),
        fetchValid8Json(VALID8_PATHS.clearancePolicy, { method: "GET" }),
      ]);

      return toAgentJson({
        jwks: keyDocumentToAgent(jwksResult, mapJwks),
        clearancePolicy: keyDocumentToAgent(policyResult, mapClearancePolicy),
      });
    } catch {
      return toAgentJson(localActionError());
    }
  }

  /**
   * Checks if the Valid8 action provider supports the given network.
   * The provider makes read-only HTTPS calls and does not depend on the wallet network.
   *
   * @returns True, as Valid8 actions do not depend on the wallet network.
   */
  supportsNetwork(): boolean {
    return true;
  }
}

/**
 * Creates a new instance of the Valid8 action provider.
 *
 * @returns A new Valid8ActionProvider instance
 */
export const valid8ActionProvider = () => new Valid8ActionProvider();
