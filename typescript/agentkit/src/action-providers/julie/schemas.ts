import { z } from "zod";

/**
 * Input schema for auditing a token contract with Julie Security Network.
 */
export const AuditContractSchema = z
  .object({
    contract: z
      .string()
      .min(1)
      .describe(
        "The token contract address to audit (EVM 0x… address, or a Solana mint address when chain is 'solana')",
      ),
    chain: z
      .string()
      .min(1)
      .default("base")
      .describe(
        "The chain the contract lives on, e.g. 'base', 'ethereum', 'bsc', 'arbitrum', 'solana'. Defaults to 'base'. Julie covers 35 EVM chains plus Solana.",
      ),
  })
  .strip()
  .describe("Instructions for auditing a token contract for honeypot / quarantine risk");

/**
 * Input schema for a focused honeypot check. Same inputs as the full audit.
 */
export const CheckHoneypotSchema = AuditContractSchema.describe(
  "Instructions for checking whether a token contract is a honeypot before buying or swapping",
);

/**
 * Input schema for quarantine status. Takes no inputs.
 */
export const QuarantineStatusSchema = z
  .object({})
  .strip()
  .describe("Instructions for fetching Julie's current quarantine count");
