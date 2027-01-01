import { z } from "zod";
import { CHAIN_SLUG_REGEX, EVM_ADDRESS_REGEX, SOLANA_ADDRESS_REGEX } from "./client";

/**
 * Input schema for auditing a token contract with Julie Security Network.
 */
export const AuditContractSchema = z
  .object({
    contract: z
      .string()
      .trim()
      .refine(
        value => EVM_ADDRESS_REGEX.test(value) || SOLANA_ADDRESS_REGEX.test(value),
        "Contract must be an EVM 0x address (40 hex chars) or a Solana base58 address",
      )
      .describe(
        "The token contract address to audit (EVM 0x… address, or a Solana mint address when chain is 'solana')",
      ),
    chain: z
      .string()
      .trim()
      .toLowerCase()
      .regex(CHAIN_SLUG_REGEX, "Chain must be a lowercase slug such as 'base' or 'solana'")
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
