import { z } from "zod";
import { KILLFLAG_CHAINS } from "./constants";

/**
 * Input schema for the token honeypot and rug-pull check.
 */
export const CheckTokenRiskSchema = z
  .object({
    address: z
      .string()
      .regex(/^0x[a-fA-F0-9]{40}$/, "Invalid token contract address")
      .describe("The ERC-20 token contract address to check before swapping it"),
    chain: z
      .enum(KILLFLAG_CHAINS)
      .default("base")
      .describe("Chain the token is on: base, eth, polygon, arb, op or avax. Defaults to base"),
  })
  .strip()
  .describe("Input for a pre-trade token honeypot and rug-pull check");

/**
 * Configuration for the Killflag action provider.
 */
export interface KillflagActionProviderConfig {
  /** Most USDC the provider may pay for one check. Defaults to 0.1, or KILLFLAG_MAX_PAYMENT_USDC. */
  maxPaymentUsdc?: number;
  /** Override the API base URL (for testing). */
  baseUrl?: string;
}
