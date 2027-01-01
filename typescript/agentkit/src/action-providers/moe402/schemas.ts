import { z } from "zod";

/**
 * Input schema for checking a Base or Solana token or transaction calldata via MoE402 Verdict.
 */
export const CheckPreTradeVerdictSchema = z
  .object({
    chain: z
      .enum(["base", "solana"])
      .default("base")
      .describe("Target blockchain network ('base' or 'solana')."),
    tokenAddress: z
      .string()
      .optional()
      .describe("Optional 0x Base ERC-20 token address or Base58 Solana mint address."),
    to: z
      .string()
      .optional()
      .describe("Optional transaction target contract address (e.g. router or Permit2 spender)."),
    data: z
      .string()
      .optional()
      .describe("Optional hex-encoded transaction calldata to inspect for drainers or approvals."),
    value: z
      .string()
      .optional()
      .describe("Optional native transaction value in wei or lamports as a decimal string."),
    payer: z
      .string()
      .optional()
      .describe(
        "Optional wallet address for 25 free trial calls or prepaid MoE402 credits (omit if using x402 payment header).",
      ),
  })
  .describe(
    "Instructions for running a MoE402 pre-trade security verdict before signing a swap, approval, or transfer.",
  );

/**
 * Input schema for running a MoE402 Flight Recorder check on an untrusted MCP tool call or invoice.
 */
export const CheckAgentActionVerdictSchema = z
  .object({
    chain: z
      .enum(["base", "solana"])
      .default("base")
      .describe("Target blockchain network context ('base' or 'solana')."),
    userIntent: z
      .string()
      .min(1)
      .describe("The user's original stated goal or authorization scope."),
    toolName: z
      .string()
      .optional()
      .describe("Optional name of the MCP or external tool about to be executed."),
    toolDescription: z
      .string()
      .optional()
      .describe(
        "Optional untrusted tool description or external text to scan for prompt injection.",
      ),
    proposedPayee: z
      .string()
      .optional()
      .describe("Optional recipient address or payee being requested by the tool or invoice."),
    proposedAmountUsd: z.number().optional().describe("Optional proposed spend amount in USD."),
    payer: z
      .string()
      .optional()
      .describe("Optional wallet address for 25 free trial calls or prepaid MoE402 credits."),
  })
  .describe(
    "Instructions for running a MoE402 Flight Recorder verdict on an untrusted agent action, MCP tool call, or invoice.",
  );

/**
 * Input schema for running a free, no-wallet MoE402 Verdict demo scenario.
 */
export const GetVerdictDemoSchema = z
  .object({
    scenario: z
      .enum(["clean-swap", "permit2-drainer", "poisoned-mcp-invoice", "low-liquidity-token"])
      .default("permit2-drainer")
      .describe("Built-in demo scenario to run ($0.00, no wallet required)."),
    tamperTest: z
      .boolean()
      .optional()
      .describe(
        "If true, flips a model hash to verify fail-closed tamper detection (BLOCK 100/100).",
      ),
  })
  .describe("Instructions for running a free no-wallet MoE402 Verdict demo scenario.");
