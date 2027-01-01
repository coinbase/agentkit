import { z } from "zod";

/**
 * Input schema for the Token Verdict action — mirrors the Token Verdict
 * service's real request contract (POST /v1/verdict):
 *
 *   { "address": "0x...", "chain": "base" | "ethereum" | "solana" }
 *
 * `address` is required; `chain` defaults to "base". (Chain selects which
 * token market to analyze; payment always settles in USDC on Base.)
 */
export const TokenVerdictSchema = z
  .object({
    address: z
      .string()
      .refine(
        value => /^0x[a-fA-F0-9]{40}$/.test(value) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value),
        "address must be a 0x token contract address (base/ethereum) or a base58 mint address (solana)",
      )
      .describe("Token contract address (0x... on base/ethereum, base58 mint on solana)"),
    chain: z
      .enum(["base", "ethereum", "solana"])
      .default("base")
      .describe("Chain label: base | ethereum | solana"),
  })
  .strip()
  .describe("Instructions for getting a token risk verdict");

export type TokenVerdictArgs = z.infer<typeof TokenVerdictSchema>;
