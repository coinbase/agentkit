import { z } from "zod";

const addressSchema = z
  .string()
  .regex(/^0x[a-fA-F0-9]{40}$/, "Invalid EVM address format")
  .describe("The 0x-prefixed 40-character hexadecimal EVM address to inspect on Base");

/**
 * Input schema for Tereno contract guard check.
 */
export const TerenoCheckContractSchema = z
  .object({
    address: addressSchema.describe(
      "Target smart contract address on Base to verify before execution",
    ),
  })
  .strict();

/**
 * Input schema for Tereno token launch guard check (exit simulation & LP depth).
 */
export const TerenoCheckTokenLaunchSchema = z
  .object({
    address: addressSchema.describe(
      "Base ERC-20 token address to simulate buy/sell exit, LP reserve depth, and owner powers",
    ),
  })
  .strict();

/**
 * Input schema for Tereno token holders guard check (top-10 concentration & deployer funding clusters).
 */
export const TerenoCheckTokenHoldersSchema = z
  .object({
    address: addressSchema.describe(
      "Base ERC-20 token address to inspect for top-10 holder concentration and deployer-funded Sybil clusters",
    ),
  })
  .strict();

/**
 * Input schema for Tereno token metadata query.
 */
export const TerenoGetTokenMetadataSchema = z
  .object({
    address: addressSchema.describe(
      "Base ERC-20 token address to inspect for verified metadata and total supply",
    ),
  })
  .strict();

/**
 * Input schema for Tereno chain snapshot query.
 */
export const TerenoGetChainSnapshotSchema = z.object({}).strict();

/**
 * Input schema for Tereno prediction evidence query.
 */
export const TerenoGetPredictionEvidenceSchema = z
  .object({
    question: z
      .string()
      .min(5)
      .max(2000)
      .describe(
        "Prediction market question, proposition, or Kalshi KX* ticker to audit resolution rules and evidence for",
      ),
    market: z
      .string()
      .optional()
      .describe(
        "Optional prediction market venue identifier ('polymarket', 'kalshi', 'cross-venue', or 'omen')",
      ),
    marketUrl: z
      .string()
      .url()
      .optional()
      .describe(
        "Optional Polymarket or Kalshi URL for live contract rule extraction and dispute-risk auditing",
      ),
  })
  .strict();

/**
 * Valid evidence aspects for Tereno Economic Entity Intelligence (`entity.evidence`).
 */
export const TerenoEntityEvidenceAspectEnum = z.enum([
  "identity",
  "corporate_structure",
  "sanctions_watchlists",
  "material_events",
  "prediction_exposure",
  "digital_footprint",
  "onchain_exposure",
]);

/**
 * Input schema for Tereno Economic Entity Intelligence (`entity.evidence`) query.
 */
export const TerenoGetEntityEvidenceSchema = z
  .object({
    query: z
      .string()
      .min(2)
      .max(200)
      .optional()
      .describe("Entity name or free-text identifier (e.g., 'NVIDIA', 'Coinbase', 'Uniswap Labs')"),
    canonicalEntityId: z
      .string()
      .regex(
        /^ent:(lei:[A-Z0-9]{20}|cik:[0-9]{10}|domain:[a-z0-9.-]+|base:0x[a-f0-9]{40}|qid:Q[0-9]+)$/,
        "Invalid canonicalEntityId format",
      )
      .optional()
      .describe("Optional canonical Tereno entity ID (e.g., 'ent:lei:549300S4KLFTLO7GSQ80')"),
    lei: z
      .string()
      .regex(/^[A-Z0-9]{18}[0-9]{2}$/, "Invalid 20-character GLEIF LEI")
      .optional()
      .describe("Optional 20-character GLEIF Legal Entity Identifier (LEI)"),
    cik: z
      .string()
      .regex(/^[0-9]{1,10}$/, "Invalid SEC EDGAR CIK")
      .optional()
      .describe("Optional SEC EDGAR Central Index Key (CIK)"),
    ticker: z
      .string()
      .regex(/^[A-Z0-9.-]{1,12}$/, "Invalid ticker symbol")
      .optional()
      .describe("Optional public equity or asset ticker symbol (e.g., 'NVDA', 'COIN')"),
    domain: z
      .string()
      .min(3)
      .max(253)
      .optional()
      .describe("Optional registrable domain name (e.g., 'nvidia.com', 'uniswap.org')"),
    address: addressSchema
      .optional()
      .describe("Optional Base contract or issuer address associated with the entity"),
    jurisdiction: z
      .string()
      .min(2)
      .max(16)
      .optional()
      .describe("Optional ISO jurisdiction hint (e.g., 'US', 'GB', 'EU')"),
    aspects: z
      .array(TerenoEntityEvidenceAspectEnum)
      .min(1)
      .max(7)
      .optional()
      .describe(
        "Optional list of evidence aspects to resolve (defaults to identity, corporate_structure, sanctions_watchlists, material_events, prediction_exposure)",
      ),
    objective: z
      .enum(["trading", "prediction_market", "procurement", "compliance", "research", "other"])
      .optional()
      .describe("Optional caller objective for telemetry and policy framing"),
    allowAmbiguous: z
      .boolean()
      .optional()
      .describe("Whether to return candidate matches when the entity resolution is ambiguous"),
  })
  .strict()
  .refine(
    data =>
      Boolean(
        data.query ||
          data.canonicalEntityId ||
          data.lei ||
          data.cik ||
          data.ticker ||
          data.domain ||
          data.address,
      ),
    {
      message:
        "At least one entity identifier is required (query, canonicalEntityId, lei, cik, ticker, domain, or address)",
    },
  );

/**
 * Input schema for Tereno quote capability action.
 */
export const TerenoQuoteContractGuardSchema = z
  .object({
    address: addressSchema.describe("Target contract address to get a preflight cost quote for"),
  })
  .strict();

/**
 * Input schema for Tereno list capabilities action.
 */
export const TerenoListCapabilitiesSchema = z.object({}).strict();

/**
 * Input schema for Tereno list bounties action.
 */
export const TerenoListBountiesSchema = z
  .object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(20)
      .describe("Maximum number of open unseeded demand bounties to return (default 20)"),
  })
  .strict();

/**
 * Input schema for Tereno publish contract fingerprint action.
 */
export const TerenoPublishContractFingerprintSchema = z
  .object({
    address: addressSchema.describe("Contract address whose fingerprint was computed"),
    bytecodeHash: z
      .string()
      .regex(/^0x[a-fA-F0-9]{64}$/, "Must be a 32-byte hex hash")
      .nullable()
      .describe("SHA-256 or keccak hash of the bytecode, or null if unverified"),
    bytecodeBytes: z
      .number()
      .int()
      .nonnegative()
      .describe("Size of the compiled bytecode in bytes"),
    computedAtBlock: z
      .number()
      .int()
      .positive()
      .describe("Block number at which the bytecode fingerprint was verified"),
    agentId: z
      .string()
      .regex(/^\d+$/)
      .optional()
      .describe("Optional canonical ERC-8004 agent ID of the publishing agent"),
    registerIfMissing: z
      .boolean()
      .optional()
      .describe("Whether to register an ERC-8004 identity if not yet registered"),
  })
  .strict();
