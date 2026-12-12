import { z } from "zod";

const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "Expected a 42 character 0x address")
  .describe("Public Hyperliquid account address (0x followed by 40 hex characters)");

const coin = () =>
  z.string().min(1).describe("Coin name, for example BTC or ETH. HIP-3 markets use dex:COIN.");

const coins = () =>
  z
    .array(z.string())
    .nullable()
    .optional()
    .describe('Only return these coins, for example ["BTC", "ETH"]');

const limit = (def: number, max: number) =>
  z
    .number()
    .int()
    .min(1)
    .max(max)
    .nullable()
    .optional()
    .transform(val => val ?? def)
    .describe("Maximum rows to return (default " + def + ", max " + max + ")");

const lookback = () =>
  z
    .number()
    .min(1)
    .nullable()
    .optional()
    .transform(val => val ?? 24)
    .describe("How far back to start, in hours (default 24)");

/**
 * Input schema for the Hyperliquid get mids action.
 */
export const GetMidsSchema = z
  .object({
    coins: coins(),
    limit: limit(50, 500),
  })
  .strict();

/**
 * Input schema for the Hyperliquid get L2 book action.
 */
export const GetL2BookSchema = z
  .object({
    coin: coin(),
    levels: limit(5, 20),
    nSigFigs: z
      .union([z.literal(2), z.literal(3), z.literal(4), z.literal(5)])
      .nullable()
      .optional()
      .describe("Aggregate prices to this many significant figures (2 to 5)"),
  })
  .strict();

/**
 * Input schema for the Hyperliquid get candles action.
 */
export const GetCandlesSchema = z
  .object({
    coin: coin(),
    interval: z
      .enum(["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "8h", "12h", "1d", "3d", "1w", "1M"])
      .nullable()
      .optional()
      .transform(val => val ?? "1h")
      .describe("Candle interval (default 1h)"),
    lookbackHours: lookback(),
    limit: limit(24, 500),
  })
  .strict();

/**
 * Input schema for the Hyperliquid get perp meta and asset contexts action.
 */
export const GetPerpMetaAndAssetCtxsSchema = z
  .object({
    coins: coins(),
    limit: limit(20, 300),
  })
  .strict();

/**
 * Input schema for the Hyperliquid get funding history action.
 */
export const GetFundingHistorySchema = z
  .object({
    coin: coin(),
    lookbackHours: lookback(),
    limit: limit(24, 500),
  })
  .strict();

/**
 * Input schema for the Hyperliquid get clearinghouse state action.
 */
export const GetClearinghouseStateSchema = z.object({ address }).strict();

/**
 * Input schema for the Hyperliquid get open orders action.
 */
export const GetOpenOrdersSchema = z
  .object({
    address,
    limit: limit(25, 200),
  })
  .strict();

/**
 * Input schema for the Hyperliquid get spot balances action.
 */
export const GetSpotBalancesSchema = z.object({ address }).strict();
