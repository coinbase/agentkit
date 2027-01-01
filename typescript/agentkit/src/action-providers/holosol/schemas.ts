import { z } from "zod";
import { HOLOSOL_SUPPORTED_CHAINS } from "./constants";

/**
 * Input schema for calling Solana or EVM JSON-RPC via Holosol SuperRPC.
 */
export const HolosolRpcRequestSchema = z
  .object({
    chain: z
      .enum(HOLOSOL_SUPPORTED_CHAINS)
      .nullable()
      .describe(
        "Target chain (solana, ethereum, base, arbitrum, optimism, polygon, avalanche, bnb, monad, hyperevm, sei, xlayer, robinhood, or elysium). Defaults to solana when null.",
      ),
    method: z
      .string()
      .min(1)
      .describe("JSON-RPC 2.0 method name (e.g., getHealth, eth_blockNumber)"),
    params: z
      .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
      .nullable()
      .describe("Optional JSON-RPC 2.0 params array or object"),
    sessionToken: z
      .string()
      .nullable()
      .describe("Optional Zero-SDK /x402/claim session token to route via /s/<token>"),
    paymentSignature: z
      .string()
      .nullable()
      .describe("Optional x402 v2 PAYMENT-SIGNATURE header value for per-call settlement"),
  })
  .strict();

/**
 * Input schema for fetching live Holosol x402 v2 pricing and prepaid USDC packs.
 */
export const HolosolGetPricingSchema = z.object({}).strict();

/**
 * Input schema for claiming a confirmed deposit into a multi-chain Zero-SDK session URL.
 */
export const HolosolClaimSessionSchema = z
  .object({
    chain: z
      .enum(HOLOSOL_SUPPORTED_CHAINS)
      .describe("Chain where the deposit transaction was sent (e.g., solana or base)"),
    txSig: z
      .string()
      .min(10)
      .describe("Confirmed on-chain transaction signature (Solana) or transaction hash (EVM)"),
  })
  .strict();

/**
 * Input schema for invoking a tool on the hosted FTL Composer MCP server.
 */
export const HolosolFtlMcpCallSchema = z
  .object({
    toolName: z
      .string()
      .min(1)
      .describe(
        "FTL Composer MCP tool name (e.g., ftl_intercompose_recipes, ftl_search_tools, ftl_list_programs)",
      ),
    arguments: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe("Optional JSON arguments object passed to the FTL MCP tool"),
  })
  .strict();
