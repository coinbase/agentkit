import { z } from "zod";

const address = z.string().regex(/^0x[a-fA-F0-9]{40}$/, "Invalid Ethereum address format");

/**
 * Input schema for the token safety check.
 */
export const CheckTokenSafetySchema = z
  .object({
    tokenAddress: address.describe("The ERC-20 token contract address on Base"),
  })
  .strip()
  .describe("Instructions for checking whether a Base token is safe to buy");

/**
 * Input schema for the counterparty (agent / x402 service) check.
 */
export const CheckCounterpartySchema = z
  .object({
    query: z
      .string()
      .min(3)
      .max(500)
      .describe(
        "The payTo or agent wallet address (0x...), the domain, or the full URL of the agent or x402 service",
      ),
  })
  .strip()
  .describe("Instructions for checking another agent or paid service before paying it");

/**
 * Input schema for the guarded swap.
 */
export const GuardedSwapSchema = z
  .object({
    tokenAddress: address.describe("The ERC-20 token contract address on Base to buy or sell"),
    side: z
      .enum(["buy", "sell"])
      .describe("buy = pay with `payWith` to get the token, sell = sell the token for `payWith`"),
    payWith: z
      .enum(["ETH", "USDC", "USDT", "cbBTC"])
      .nullable()
      .describe(
        "Asset to pay with when buying, or to receive when selling. Defaults to ETH. USDT on Base is the bridged USDT.",
      ),
    amount: z
      .string()
      .regex(/^\d+(\.\d+)?$/, "Amount must be a positive number")
      .describe(
        "Amount in whole units of what the wallet sends: the payWith asset when buying (e.g. '0.01' ETH or '20' USDC), tokens when selling (e.g. '1500')",
      ),
    slippageBps: z
      .number()
      .int()
      .min(1)
      .max(1000)
      .nullable()
      .describe("Maximum slippage in basis points (100 = 1%). Defaults to 100."),
    acceptRisk: z
      .boolean()
      .nullable()
      .describe(
        "Only set to true if the user explicitly accepts that the token's sale could not be verified (decision FLAG). Never overrides BLOCK.",
      ),
  })
  .strip()
  .describe("Instructions for swapping a Base token with a safety check first");
