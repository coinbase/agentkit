import { z } from "zod";

/**
 * Input schema for listing Coinbase tokenized-stock pools on Base mainnet.
 */
export const ListBaseStockPoolsSchema = z
  .object({
    token: z
      .string()
      .nullable()
      .optional()
      .describe("Optional ticker filter, e.g. NVDAc or wdcc. Case-insensitive, including BRK.Bc"),
    minTvlUsd: z
      .number()
      .min(0)
      .nullable()
      .optional()
      .describe("Minimum pool TVL in USD. Default 1000"),
  })
  .strict();

/**
 * Input schema for suggesting a liquidity price range for a Base stock pool.
 */
export const SuggestRangeSchema = z
  .object({
    poolId: z
      .string()
      .min(1)
      .describe("Pool address, 32-byte Uniswap v4 pool id, or a stock ticker such as NVDAc"),
    window: z
      .enum(["7d", "30d"])
      .nullable()
      .optional()
      .describe("Hourly-close window ('7d' or '30d'). Default '7d'"),
    priceMin: z
      .number()
      .positive()
      .nullable()
      .optional()
      .describe("Custom range lower price, quote per 1 base. Set with priceMax"),
    priceMax: z
      .number()
      .positive()
      .nullable()
      .optional()
      .describe("Custom range upper price, quote per 1 base. Set with priceMin"),
  })
  .strict();
