import { z } from "zod";

/**
 * Input schema for searching markets.
 */
export const SearchMarketsSchema = z
  .object({
    query: z
      .string()
      .nullable()
      .transform(val => val ?? undefined)
      .describe("Words to search for in market titles, e.g. 'bitcoin'. Null lists all markets."),
    category: z
      .string()
      .nullable()
      .transform(val => val ?? undefined)
      .describe("Only markets in this category, e.g. 'Crypto', 'Politics', 'Sports'"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .nullable()
      .transform(val => val ?? 10)
      .describe("Maximum number of markets to return (1-100, default 10)"),
  })
  .describe("Search PredictAsiaX prediction markets");

/**
 * Input schema for listing grouped events.
 */
export const ListEventsSchema = z
  .object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .nullable()
      .transform(val => val ?? 10)
      .describe("Maximum number of events to return (1-100, default 10)"),
  })
  .describe("List PredictAsiaX events (groups of related markets)");

/**
 * Input schema for the actions that take one market id.
 */
export const MarketIdSchema = z
  .object({
    marketId: z.string().min(1).describe("The market id, e.g. 'btc-200000-hit-2026'"),
  })
  .describe("A PredictAsiaX market id");

/**
 * Input schema for the price history action.
 */
export const PriceHistorySchema = z
  .object({
    marketId: z.string().min(1).describe("The market id"),
    range: z
      .enum(["1h", "6h", "1d", "7d", "30d", "90d"])
      .nullable()
      .transform(val => val ?? "1d")
      .describe("History window (default 1d)"),
  })
  .describe("Get the YES probability history of a PredictAsiaX market");

/**
 * Input schema for actions without arguments.
 */
export const EmptySchema = z.object({}).describe("No input required");

/**
 * Input schema for placing a limit order.
 */
export const PlaceOrderSchema = z
  .object({
    marketId: z.string().min(1).describe("The market id"),
    outcome: z.enum(["yes", "no"]).describe("The outcome to trade"),
    side: z
      .enum(["buy", "sell"])
      .describe("'buy' to buy shares of the outcome, 'sell' to sell shares you hold"),
    size: z.number().positive().describe("Number of shares"),
    price: z
      .number()
      .min(0.0001)
      .max(0.9999)
      .describe(
        "Limit price in USDT per share. Between 0.04 and 0.96 prices use 0.01 steps; outside that range 0.001 steps",
      ),
    postOnly: z
      .boolean()
      .nullable()
      .transform(val => val ?? false)
      .describe("Rest on the book only; reject instead of trading immediately (default false)"),
  })
  .describe("Place a limit order on a PredictAsiaX market");

/**
 * Input schema for cancelling an order.
 */
export const CancelOrderSchema = z
  .object({
    orderId: z.string().min(1).describe("The order id returned when the order was placed"),
  })
  .describe("Cancel a resting PredictAsiaX order");
