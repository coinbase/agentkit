import { z } from "zod";

const tokenId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,128}$/, "Invalid token id")
  .nullable()
  .describe("Opaque token id from get_trnch_heat. Provide this or token.");
const token = z
  .string()
  .regex(/^0x[a-fA-F0-9]{40}$/, "Invalid Ethereum address format")
  .nullable()
  .describe("Token contract address. Provide this or tokenId.");
const slippageBps = z
  .number()
  .int()
  .min(10)
  .max(5000)
  .nullable()
  .transform(val => val ?? 100)
  .describe("Max slippage in basis points (100 = 1%). Default 100.");

/**
 * Input schema for the TRNCH stats.
 */
export const GetTrnchStatsSchema = z.object({}).strip().describe("No input needed");

/**
 * Input schema for the TRNCH Heat feed.
 */
export const GetTrnchHeatSchema = z
  .object({
    since: z
      .string()
      .nullable()
      .describe(
        "nextSince returned by the previous call, to get only new entries. Null on the first call.",
      ),
  })
  .strip();

/**
 * Input schema for a TRNCH buy.
 */
export const TrnchBuySchema = z
  .object({
    tokenId,
    token,
    amountUsd: z
      .number()
      .positive()
      .max(50000)
      .describe("Amount to spend in US dollars, paid in USDG"),
    slippageBps,
  })
  .strip()
  .refine(v => v.tokenId || v.token, { message: "Provide tokenId or token" });

/**
 * Input schema for a TRNCH sell. The token is named by its address, so the approval can be checked against it.
 */
export const TrnchSellSchema = z
  .object({
    token: z
      .string()
      .regex(/^0x[a-fA-F0-9]{40}$/, "Invalid Ethereum address format")
      .describe("Contract address of the token to sell, as returned by trnch_buy"),
    percent: z
      .number()
      .positive()
      .max(100)
      .describe("Share of the wallet balance to sell, 100 = all"),
    slippageBps,
  })
  .strip();

// Responses of the TRNCH API. Only these fields reach the agent; anything else is dropped.

const address = z.string().regex(/^0x[a-fA-F0-9]{40}$/);
const calldata = z.string().regex(/^0x(?:[a-fA-F0-9]{2})+$/);
const integer = z.string().regex(/^\d{1,78}$/);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const count = z.number().nullish();

export const StatsResponseSchema = z.object({
  windowHours: count,
  tokensSpotted: count,
  tokensInHeat: count,
  keptOutHighRisk: count,
  rugsDetected: count,
  rugsNeverInHeat: count,
  medianDetectionSeconds: count,
  medianDetectionWindowHours: count,
  routers: count,
  feePct: count,
  feePctMajorPair: count,
  feePctNewToken: count,
});

export const HeatResponseSchema = z.object({
  nextSince: z.number(),
  heat: z.array(
    z.object({
      id,
      rank: z.number(),
      heatScore: z.number(),
      momentum: z.number(),
      priceUsd: z.number(),
      liquidityUsd: z.number(),
      volume1hUsd: count,
      volume24hUsd: count,
      priceChange5mPct: count,
      priceChange1hPct: count,
      traders24h: count,
      status: z.enum(["active", "draining"]),
      enteredHeatAt: count,
    }),
  ),
  new: z.array(
    z.object({
      id,
      status: z.literal("unverified"),
      spottedAt: z.number(),
      priceUsd: z.number(),
      liquidityUsd: z.number(),
    }),
  ),
});

export const RegisterMessageSchema = z.object({ message: z.string().max(1_000) });
export const RegisterKeySchema = z.object({
  key: z.string().regex(/^trnch_bot_[A-Za-z0-9_-]{43}$/),
});

export const BuiltSwapSchema = z.object({
  router: z.string().max(20),
  chainId: z.number(),
  from: address,
  quote: z.object({ amountOut: integer }),
  approval: z.object({ to: address, data: calldata }).nullish(),
  tx: z.object({ to: address, data: calldata, value: integer.nullish(), gas: integer.nullish() }),
});
