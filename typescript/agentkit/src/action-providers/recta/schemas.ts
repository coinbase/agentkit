import { z } from "zod";
import { RECTA_ASSETS, RECTA_BASELINE_PROVIDERS, RECTA_DESTINATION_NETWORKS } from "./constants";

const DestinationNetworkSchema = z
  .enum(RECTA_DESTINATION_NETWORKS)
  .describe("Recta's name for the destination network, e.g. 'arbitrum', 'base' or 'ethereum'");

const AssetSchema = z
  .enum(RECTA_ASSETS)
  .nullable()
  .transform(val => val ?? "USDC")
  .describe("The stablecoin to move: 'USDC', 'USDT' or 'USDG' (defaults to USDC)");

/**
 * Input schema for the route coverage and saving odds actions.
 */
export const RectaCorridorSchema = z
  .object({
    destinationNetwork: DestinationNetworkSchema,
    asset: AssetSchema,
  })
  .strip()
  .describe("A cross-chain stablecoin corridor that starts on the wallet's current network");

/**
 * Input schema for the route comparison action.
 */
export const RectaCompareRouteSchema = z
  .object({
    destinationNetwork: DestinationNetworkSchema,
    asset: AssetSchema,
    amount: z
      .string()
      .regex(
        /^(0|[1-9]\d{0,11})(\.\d{1,6})?$/,
        "Amount must be a decimal number of whole units, e.g. 6000 or 250.5",
      )
      .refine(val => !/^0(\.0+)?$/.test(val), "Amount must be above zero")
      .describe("The amount to move in whole units, e.g. '6000' for 6,000 USDC"),
    baselineProvider: z
      .enum(RECTA_BASELINE_PROVIDERS)
      .describe(
        "The route the agent would use without Recta (e.g. 'stargate_v2' or 'across'). The saving is measured against it",
      ),
    recipient: z
      .string()
      .regex(/^0x[a-fA-F0-9]{40}$/, "Invalid address format")
      .nullable()
      .describe(
        "Who receives the funds on the destination network (defaults to the wallet address)",
      ),
  })
  .strip()
  .describe(
    "A planned cross-chain stablecoin transfer to compare against a cheaper provable route",
  );
