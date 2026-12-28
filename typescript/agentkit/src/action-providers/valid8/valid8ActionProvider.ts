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
  fetchValid8Json,
  isRecord,
  summarizePaymentRequired,
  toAgentJson,
} from "./utils";

/**
 * Extracts a message from an untrusted response body
 *
 * @param body - The parsed response body
 * @param fallback - The message used when the body has no message
 * @returns The server message or the fallback message
 */
const extractMessage = (body: unknown, fallback: string): string => {
  if (isRecord(body) && typeof body.message === "string") {
    return body.message;
  }
  return fallback;
};

/**
 * Converts a request failure code into a structured agent result
 *
 * @param error - The failure code from the fetch helper
 * @returns A structured error result
 */
const fetchErrorToAgent = (error: string): Record<string, unknown> => {
  if (error === "timeout") {
    return { status: "timeout", message: "The Valid8 request timed out." };
  }

  if (error === "network_error") {
    return {
      status: "network_error",
      message: "Could not reach Valid8. Check network access and try again.",
    };
  }

  if (error === "response_too_large") {
    return {
      status: "error",
      error: "response_too_large",
      message: "The Valid8 response exceeded the input limit.",
    };
  }

  if (error === "invalid_json") {
    return {
      status: "error",
      error: "invalid_json",
      message: "The Valid8 response was not valid JSON.",
    };
  }

  return { status: "error", error, message: "The Valid8 request failed." };
};

/**
 * Converts a non-success HTTP status into a structured agent result
 *
 * @param status - The HTTP status code
 * @param body - The parsed response body
 * @returns A structured error result
 */
const httpStatusToAgent = (status: number, body: unknown): Record<string, unknown> => {
  if (status === 400 || status === 422) {
    return {
      status: "invalid_input",
      httpStatus: status,
      message: extractMessage(body, "Valid8 rejected the request inputs."),
    };
  }

  if (status === 429) {
    return {
      status: "rate_limited",
      httpStatus: 429,
      message: "Valid8 rate limit reached. Wait and try again.",
    };
  }

  if (status >= 300 && status < 400) {
    return {
      status: "error",
      error: "redirect_not_followed",
      httpStatus: status,
      message: "Valid8 returned a redirect and this provider does not follow redirects.",
    };
  }

  return {
    status: "error",
    httpStatus: status,
    message: extractMessage(body, `Valid8 returned HTTP ${status}.`),
  };
};

/**
 * Converts a signed key document response into a result part
 *
 * @param result - The fetch result for the document
 * @returns The document or a structured error for that part
 */
const keyDocumentToAgent = (result: Valid8FetchResult): unknown => {
  if (result.error !== null) {
    return {
      error: result.error,
      message: fetchErrorToAgent(result.error).message,
    };
  }

  if (result.status === 200) {
    if (isRecord(result.json)) {
      return result.json;
    }
    return {
      status: "error",
      error: "unexpected_response",
      httpStatus: 200,
      message: "Valid8 returned an unexpected response.",
    };
  }

  return {
    error: `http_${result.status}`,
    httpStatus: result.status,
    message: extractMessage(result.json, `Valid8 returned HTTP ${result.status}.`),
  };
};

/**
 * Valid8ActionProvider is a read-only action provider for Valid8 decision checks
 * and Ed25519 decision proof verification for x402 agent payments.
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
   * @returns A JSON string with the decision, a payment_required result, or a structured error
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
- When payment is required, the result says so with payment options.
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
        return toAgentJson(result.json);
      }

      return toAgentJson(httpStatusToAgent(result.status, result.json));
    } catch (error: unknown) {
      return toAgentJson({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Asks Valid8 to authorize a payment intent for an x402 seller.
   * The Valid8 endpoint is paid per call over x402 and this action never pays.
   *
   * @param args - The payment intent parameters
   * @returns A JSON string with the decision or liability artifact, a payment_required result, or a structured error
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
        return toAgentJson(result.json);
      }

      return toAgentJson(httpStatusToAgent(result.status, result.json));
    } catch (error: unknown) {
      return toAgentJson({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Verifies a Valid8 signed liability artifact, an EIP-712 ClearancePass,
   * or a valid8.quorum.v1 witness bundle. This action is free.
   *
   * @param args - The proof objects to verify
   * @returns A JSON string with the verification result or a structured error
   */
  @CreateAction({
    name: "valid8_verify_proof",
    description: `This tool verifies a Valid8 signed liability artifact, an EIP-712 ClearancePass, or a valid8.quorum.v1 witness bundle.
It takes the following inputs:
- liabilityArtifact: optional signed liability artifact object
- onchainPass: optional ClearancePass object
- quorumBundle: optional witness bundle object

Important notes:
- This endpoint is free.
- Returns valid, signatureValid, signerRecognized, expired, decision, and quorum fields when present.
- valid false means the proof must not be relied on.`,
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

      const payload: Record<string, unknown> = {};
      if (args.liabilityArtifact !== null && args.liabilityArtifact !== undefined) {
        payload.liabilityArtifact = args.liabilityArtifact;
      }
      if (args.onchainPass !== null && args.onchainPass !== undefined) {
        payload.onchainPass = args.onchainPass;
      }
      if (args.quorumBundle !== null && args.quorumBundle !== undefined) {
        payload.quorumBundle = args.quorumBundle;
      }

      const result = await fetchValid8Json(VALID8_PATHS.verifyProof, {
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
        return toAgentJson(result.json);
      }

      return toAgentJson(httpStatusToAgent(result.status, result.json));
    } catch (error: unknown) {
      return toAgentJson({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Reads the live Valid8 witness directory for valid8.quorum.v1. This action is free.
   *
   * @param _args - No parameters
   * @returns A JSON string with the live witness directory or a structured error
   */
  @CreateAction({
    name: "valid8_list_witnesses",
    description: `This tool reads the live Valid8 witness directory for valid8.quorum.v1.
It takes no inputs.

Important notes:
- This endpoint is free.
- Returns the live threshold, activeCount, voting, and active witness public keys.`,
    schema: Valid8EmptySchema,
  })
  async listWitnesses(_args: z.infer<typeof Valid8EmptySchema>): Promise<string> {
    try {
      const result = await fetchValid8Json(VALID8_PATHS.witnesses, { method: "GET" });

      if (result.error !== null) {
        return toAgentJson(fetchErrorToAgent(result.error));
      }

      if (result.status === 200) {
        if (!isRecord(result.json)) {
          return toAgentJson({
            status: "error",
            error: "unexpected_response",
            httpStatus: 200,
            message: "Valid8 returned an unexpected response.",
          });
        }

        const data = result.json;
        const witnesses = Array.isArray(data.witnesses) ? data.witnesses : [];
        return toAgentJson({
          version: data.version ?? null,
          threshold: data.threshold ?? null,
          activeCount: data.activeCount ?? null,
          voting: data.voting ?? null,
          witnesses,
        });
      }

      return toAgentJson(httpStatusToAgent(result.status, result.json));
    } catch (error: unknown) {
      return toAgentJson({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Reads a valid8.quorum.v1 witness bundle by decision id. This action is free.
   *
   * @param args - The quorum bundle lookup parameters
   * @returns A JSON string with the bundle, a not_found result, or a structured error
   */
  @CreateAction({
    name: "valid8_get_quorum_bundle",
    description: `This tool reads a valid8.quorum.v1 witness bundle from Valid8 by decision id.
It takes the following inputs:
- decisionId: the decision identifier

Important notes:
- This endpoint is free.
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
        const body = isRecord(result.json) ? result.json : {};
        return toAgentJson({ ...body, status: "not_found" });
      }

      if (result.status === 200) {
        return toAgentJson(result.json);
      }

      return toAgentJson(httpStatusToAgent(result.status, result.json));
    } catch (error: unknown) {
      return toAgentJson({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Reads the Valid8 Ed25519 public signing keys and the published clearance
   * intent-binding policy. This action is free.
   *
   * @param _args - No parameters
   * @returns A JSON string with the JWKS and clearance policy, or a partial result with an error part
   */
  @CreateAction({
    name: "valid8_get_signing_keys",
    description: `This tool reads the Valid8 Ed25519 public signing keys and the published clearance intent-binding policy.
It takes no inputs.

Important notes:
- This endpoint is free.
- Use these documents for independent verification.`,
    schema: Valid8EmptySchema,
  })
  async getSigningKeys(_args: z.infer<typeof Valid8EmptySchema>): Promise<string> {
    try {
      const [jwksResult, policyResult] = await Promise.all([
        fetchValid8Json(VALID8_PATHS.jwks, { method: "GET" }),
        fetchValid8Json(VALID8_PATHS.clearancePolicy, { method: "GET" }),
      ]);

      return toAgentJson({
        jwks: keyDocumentToAgent(jwksResult),
        clearancePolicy: keyDocumentToAgent(policyResult),
      });
    } catch (error: unknown) {
      return toAgentJson({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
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
