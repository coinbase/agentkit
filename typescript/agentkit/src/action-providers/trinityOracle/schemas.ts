import { z } from "zod";

/**
 * Input schema for reading the Trinity Cosmic Oracle price and availability.
 */
export const GetTrinityOracleInfoSchema = z.object({}).strict();

/**
 * Input schema for paying for one randomness request.
 */
export const RequestTrinityRandomnessSchema = z.object({}).strict();

/**
 * Input schema for reading or refunding one request.
 */
export const TrinityRequestIdSchema = z
  .object({
    requestId: z
      .string()
      .regex(/^0x[0-9a-fA-F]{64}$/, "requestId must be a 32-byte hex string")
      .describe("The requestId returned when the randomness was requested"),
  })
  .strict();
