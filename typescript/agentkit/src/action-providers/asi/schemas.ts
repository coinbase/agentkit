import { z } from "zod";

const asiName = z
  .string()
  .min(1)
  .describe(
    'A .asi name, e.g. "myagent.asi". A bare label such as "myagent" is treated as "myagent.asi".',
  );

/**
 * Input schema for resolving a .asi name to an address.
 */
export const ResolveAsiNameSchema = z
  .object({
    name: asiName,
    chainId: z
      .number()
      .int()
      .positive()
      .nullable()
      .describe(
        "EVM chain id to resolve for (e.g. 8453 for Base). Null uses the network the wallet is on.",
      ),
  })
  .strip()
  .describe("Instructions for resolving a .asi name to an address");

/**
 * Input schema for looking up the .asi primary name of an address.
 */
export const GetAsiNameSchema = z
  .object({
    address: z
      .string()
      .nullable()
      .describe("The 0x address to look up. Null uses the agent's own wallet address."),
  })
  .strip()
  .describe("Instructions for looking up the .asi primary name of an address");

/**
 * Input schema for checking availability and price of a .asi name.
 */
export const CheckAsiNameSchema = z
  .object({
    name: asiName,
    years: z
      .number()
      .int()
      .min(1)
      .max(10)
      .nullable()
      .describe("Years to price (1-10). Null means 1."),
  })
  .strip()
  .describe("Instructions for checking whether a .asi name is available and its price");

/**
 * Input schema for registering a .asi name.
 */
export const RegisterAsiNameSchema = z
  .object({
    name: asiName,
    years: z
      .number()
      .int()
      .min(1)
      .max(10)
      .nullable()
      .describe("Years to register for (1-10). Null means 1."),
  })
  .strip()
  .describe("Instructions for registering a .asi name for the agent's wallet");

/**
 * Input schema for setting the wallet's .asi primary name.
 */
export const SetAsiPrimaryNameSchema = z
  .object({ name: asiName })
  .strip()
  .describe("Instructions for making a .asi name the agent wallet's primary name");
