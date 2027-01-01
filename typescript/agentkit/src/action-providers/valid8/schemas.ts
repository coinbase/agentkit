import { z } from "zod";
import { BASE_CHAIN_ID } from "./constants";

/**
 * Schema for listing Valid8 witnesses (no parameters required)
 */
export const Valid8EmptySchema = z.object({}).strict().describe("No parameters required");

/**
 * Input schema for a Valid8 counterparty precheck
 */
export const PrecheckCounterpartySchema = z
  .object({
    subject: z
      .string()
      .url()
      .refine(value => value.startsWith("https://"), {
        message: "subject must be an https URL",
      })
      .describe("The https URL of the merchant endpoint to check"),
    chainId: z
      .literal(8453)
      .nullable()
      .transform(value => value ?? BASE_CHAIN_ID)
      .describe("Chain id for the payment recipient. Supported value is 8453 (Base)."),
    paymentAsset: z
      .literal("USDC")
      .nullable()
      .transform(value => value ?? "USDC")
      .describe("Payment asset for the recipient. Supported value is USDC."),
    paymentRecipient: z
      .string()
      .regex(/^0x[0-9a-fA-F]{40}$/)
      .describe("The Base payment recipient address"),
    freshnessSeconds: z
      .number()
      .int()
      .min(0)
      .max(86400)
      .nullable()
      .describe("Optional maximum age of evidence in seconds"),
  })
  .strict();

/**
 * Input schema for a Valid8 payment intent authorization
 */
export const AuthorizeIntentSchema = z
  .object({
    expectedHost: z
      .string()
      .min(1)
      .max(253)
      .describe("The expected seller host for the payment intent"),
    resource: z
      .string()
      .url()
      .refine(value => value.startsWith("https://"), {
        message: "resource must be an https URL",
      })
      .describe("The https resource URI for the payment intent"),
    payTo: z.string().min(1).max(128).describe("The payment recipient address"),
    maxAmount: z
      .string()
      .regex(/^[0-9]{1,78}$/)
      .describe("The maximum amount in integer token base units as a decimal string"),
    network: z
      .string()
      .regex(/^[a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,64}$/)
      .nullable()
      .describe("Optional CAIP-2 network identifier"),
    asset: z.string().max(128).nullable().describe("Optional payment asset identifier"),
    paymentNonce: z
      .string()
      .regex(/^0x[0-9a-fA-F]{64}$/)
      .nullable()
      .describe("Optional 32 byte payment nonce"),
    intentKey: z.string().max(128).nullable().describe("Optional caller intent key"),
    chainId: z.number().int().positive().nullable().describe("Optional numeric chain id"),
  })
  .strict();

/**
 * Input schema for a Valid8 proof verification
 */
export const VerifyProofSchema = z
  .object({
    liabilityArtifact: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe("Optional signed liability artifact object"),
    onchainPass: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe("Optional EIP-712 ClearancePass object"),
    quorumBundle: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe("Optional valid8.quorum.v1 witness bundle object"),
  })
  .strict()
  .refine(
    data =>
      data.liabilityArtifact !== null || data.onchainPass !== null || data.quorumBundle !== null,
    { message: "Provide liabilityArtifact, onchainPass, or quorumBundle" },
  );

/**
 * Input schema for a Valid8 quorum bundle lookup
 */
export const GetQuorumBundleSchema = z
  .object({
    decisionId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .describe("The Valid8 decision identifier"),
  })
  .strict();
