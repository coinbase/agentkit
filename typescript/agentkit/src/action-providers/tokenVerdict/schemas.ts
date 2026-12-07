import { z } from "zod";

export const TOKEN_VERDICT_CHAINS = [
  "base",
  "eth",
  "bsc",
  "polygon",
  "arbitrum",
  "optimism",
  "solana",
] as const;

const tokenInput = {
  tokenAddress: z
    .string()
    .min(32)
    .max(64)
    .describe("Token contract address (0x… on EVM chains) or Solana mint address"),
  chain: z
    .enum(TOKEN_VERDICT_CHAINS)
    .default("base")
    .describe("Chain the token lives on. Defaults to base."),
};

export const GetTokenVerdictSchema = z
  .object(tokenInput)
  .strip()
  .describe("Get a graded rug-pull / honeypot verdict (A to F) for a token before trading it");

export const VetTokenSchema = z
  .object(tokenInput)
  .strip()
  .describe("Get the full token safety report behind the verdict");
