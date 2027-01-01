import { z } from "zod";

/**
 * Configuration options for ToolVouchActionProvider.
 */
export interface ToolVouchConfig {
  /**
   * Maximum USDC the agent may pay for a single paid ToolVouch call.
   * Default: 0.05 (or TOOLVOUCH_MAX_PAYMENT_USDC env var).
   */
  maxPaymentUsdc?: number;

  /** ToolVouch base URL. Default: https://toolvouch.tbyuh88.workers.dev */
  baseUrl?: string;

  /** TokenVouch base URL. Default: https://tokenvouch.tbyuh88.workers.dev */
  tokenVouchUrl?: string;
}

/**
 * Input schema for finding verified x402 tools (free).
 */
export const FindToolsSchema = z
  .object({
    task: z
      .string()
      .min(2)
      .describe("What you need done, in plain words, e.g. 'web search' or 'weather forecast'"),
    maxPriceUsd: z
      .number()
      .positive()
      .nullable()
      .describe("Highest price per call in USD you would pay; null for no preference"),
  })
  .strip()
  .describe("Instructions for finding verified paid x402 tools for a task");

/**
 * Input schema for routing a data task through ToolVouch (paid).
 */
export const RouteTaskSchema = z
  .object({
    task: z
      .string()
      .min(2)
      .describe("Kind of tool needed, e.g. 'web search', 'weather forecast', 'token price'"),
    query: z
      .string()
      .describe("The actual input for the tool: the search query, city, URL, symbol, etc."),
  })
  .strip()
  .describe("Instructions for routing a data task to the best verified x402 tool");

/**
 * Input schema for a Base token safety check (paid).
 */
export const CheckTokenSchema = z
  .object({
    tokenAddress: z
      .string()
      .regex(/^0x[a-fA-F0-9]{40}$/, "Invalid Ethereum address format")
      .describe("ERC-20 token contract address on Base"),
  })
  .strip()
  .describe("Instructions for checking whether a Base token is safe to buy and sell");
