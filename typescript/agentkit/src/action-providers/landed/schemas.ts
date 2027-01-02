import { z } from "zod";

const tokenDescription =
  "The token's symbol (e.g. 'USDC', 'ETH') or its contract address on that network";

const networkDescription =
  "The network, as an AgentKit network id (e.g. 'base-mainnet', 'arbitrum-mainnet') or a Landed chain id for other chains (e.g. 'sol', 'btc', 'tron')";

/**
 * Input schema for pricing a swap or bridge across providers.
 */
export const GetCheapestSwapQuoteSchema = z
  .object({
    fromToken: z.string().min(1).describe(`The token to send. ${tokenDescription}`),
    fromNetwork: z
      .string()
      .nullable()
      .describe(
        `The network the token is sent from. ${networkDescription}. Defaults to the wallet's current network`,
      ),
    toToken: z.string().min(1).describe(`The token to receive. ${tokenDescription}`),
    toNetwork: z
      .string()
      .nullable()
      .describe(
        `The network the token is received on. ${networkDescription}. Defaults to the same network as fromNetwork`,
      ),
    amount: z
      .string()
      .regex(/^\d+(\.\d+)?$/, "Amount must be a positive number in whole units")
      .describe("The amount of fromToken to send, in whole units (e.g. '1.5' ETH or '25' USDC)"),
    depositOnly: z
      .boolean()
      .nullable()
      .transform(val => val ?? false)
      .describe(
        "Only price routes that are paid with one plain token transfer to a deposit address (defaults to false)",
      ),
  })
  .strip()
  .describe("Instructions for pricing a swap or bridge with Landed");

/**
 * Input schema for making a swap or bridge with the agent's wallet.
 */
export const SwapOrBridgeSchema = z
  .object({
    fromToken: z
      .string()
      .min(1)
      .describe(`The token to send from the wallet's current network. ${tokenDescription}`),
    toToken: z.string().min(1).describe(`The token to receive. ${tokenDescription}`),
    toNetwork: z
      .string()
      .nullable()
      .describe(
        `The network the token is received on. ${networkDescription}. Defaults to the wallet's current network`,
      ),
    amount: z
      .string()
      .regex(/^\d+(\.\d+)?$/, "Amount must be a positive number in whole units")
      .describe("The amount of fromToken to send, in whole units (e.g. '1.5' ETH or '25' USDC)"),
    recipient: z
      .string()
      .min(1)
      .describe(
        "The address that receives toToken on the destination network. Always set it explicitly: the wallet may have a different address on each network",
      ),
    minAmountOut: z
      .string()
      .regex(/^\d+(\.\d+)?$/, "minAmountOut must be a positive number in whole units")
      .nullable()
      .describe(
        "Refuse the swap if less than this much toToken, in whole units, would arrive. Usually amountOut from the quote, less a small margin",
      ),
    slippageBps: z
      .number()
      .int()
      .min(1)
      .max(1000)
      .nullable()
      .describe(
        "The maximum slippage in basis points, from 1 to 1000 (100 = 1%). Leave null for the route's own",
      ),
    depositOnly: z
      .boolean()
      .nullable()
      .transform(val => val ?? false)
      .describe(
        "Only use routes paid with one plain token transfer to a deposit address, for wallets whose policies limit contract calls (defaults to false)",
      ),
    idempotencyKey: z
      .string()
      .min(1)
      .max(255)
      .nullable()
      .describe(
        "A unique key for this payment, such as a UUID. Reuse the same key when retrying the same payment so it is never paid twice. Leave null to have one made",
      ),
  })
  .strip()
  .describe("Instructions for swapping or bridging tokens with Landed");

/**
 * Input schema for following a swap to the end.
 */
export const GetSwapStatusSchema = z
  .object({
    orderId: z
      .string()
      .nullable()
      .describe("The Landed order id returned by swap_or_bridge, when the swap was an order"),
    provider: z
      .string()
      .nullable()
      .describe("The provider returned by swap_or_bridge, used together with trackingId"),
    trackingId: z
      .string()
      .nullable()
      .describe("The trackingId returned by swap_or_bridge, used together with provider"),
  })
  .strip()
  .describe("Instructions for checking a Landed swap");
