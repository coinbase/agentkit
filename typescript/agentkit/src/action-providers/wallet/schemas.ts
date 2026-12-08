import { z } from "zod";

/**
 * Schema for the get_wallet_details action.
 * This action doesn't require any input parameters, so we use an empty object schema.
 */
export const GetWalletDetailsSchema = z.object({});

/**
 * Input schema for native transfer action.
 */
export const NativeTransferSchema = z
  .object({
    to: z
        .string()
        .regex(/^0x[0-9a-fA-F]{40}$/, "Invalid EVM address: expected 0x followed by 40 hex characters. An invalid address means the transfer fails irreversibly or reaches an unintended recipient.")
        .describe("The destination address to receive the funds"),
    value: z
        .string()
        .regex(/^\d+(\.\d+)?$/, "Value must be a non-negative decimal string, e.g. 1 or 0.00001. No scientific notation, no separators, no negative values.")
        .describe("The amount to transfer in whole units e.g. 1 ETH or 0.00001 ETH"),
  })
  .describe("Instructions for transferring native tokens");
