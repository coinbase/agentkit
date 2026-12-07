import { z } from "zod";

/**
 * Digest algorithms the qstate notary accepts, with their hex lengths.
 */
export const QSTATE_HASH_ALGS = {
  sha256: 64,
  "sha3-256": 64,
  blake3: 64,
  "blake2s-256": 64,
  "sha512-256": 64,
  sha384: 96,
  "sha3-384": 96,
  sha512: 128,
  "sha3-512": 128,
  "blake2b-512": 128,
} as const;

export type QstateHashAlg = keyof typeof QSTATE_HASH_ALGS;

const hashAlgSchema = z
  .enum(Object.keys(QSTATE_HASH_ALGS) as [QstateHashAlg, ...QstateHashAlg[]])
  .default("sha256")
  .describe("Digest algorithm of the hash(es). Defaults to sha256.");

const contextSchema = z
  .string()
  .max(256)
  .regex(/^[^\r\n]*$/, "context must not contain newlines")
  .optional()
  .describe("Optional label signed together with the digest, e.g. a file name or order id");

const hexSchema = z
  .string()
  .regex(/^(0x)?[0-9a-fA-F]+$/, "must be a hex string")
  .describe("Hex digest of the data (the data itself never leaves the agent)");

/**
 * Configuration options for QstateNotaryActionProvider.
 */
export interface QstateNotaryConfig {
  /**
   * Base URL of the notary. Default: https://qstate.tensorust.com
   */
  baseUrl?: string;

  /**
   * Maximum payment per request in whole USDC. Default: 0.1 (the batch price).
   */
  maxPaymentUsdc?: number;
}

/**
 * Input schema for notarizing one digest.
 */
export const NotarizeHashSchema = z
  .object({
    hash: hexSchema
      .optional()
      .describe(
        "Hex digest of the data to notarize. Give either hash or text, not both. The data itself never leaves the agent.",
      ),
    text: z
      .string()
      .optional()
      .describe(
        "Text to notarize. It is hashed locally with sha256 and only the digest is sent. Give either hash or text, not both.",
      ),
    hashAlg: hashAlgSchema,
    context: contextSchema,
  })
  .strip()
  .describe("Instructions for notarizing one digest with the qstate notary");

/**
 * Input schema for notarizing up to 1,000 digests under one signature.
 */
export const NotarizeBatchSchema = z
  .object({
    hashes: z
      .array(hexSchema)
      .min(1)
      .max(1000)
      .describe("1 to 1,000 hex digests, all computed with hashAlg"),
    hashAlg: hashAlgSchema,
    context: contextSchema,
  })
  .strip()
  .describe("Instructions for notarizing up to 1,000 digests under one signature");

/**
 * Input schema for verifying a notary receipt.
 */
export const VerifyReceiptSchema = z
  .object({
    receipt: z
      .record(z.string(), z.unknown())
      .describe("The receipt object returned by notarize_hash or notarize_batch"),
    item: z
      .object({
        hash: z.string().describe("One hash from the batch"),
        index: z.number().int().nonnegative().describe("Its index in the batch"),
        audit_path: z.array(z.string()).describe("Its Merkle audit path from the batch result"),
      })
      .optional()
      .describe("For a batch receipt: the inclusion proof of the one hash to check"),
  })
  .strip()
  .describe("Instructions for verifying a qstate notary receipt");
