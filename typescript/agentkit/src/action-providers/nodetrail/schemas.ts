import { z } from "zod";

/**
 * Shared input schema for the Nodetrail actions. Each action uses the
 * fields that apply to it; unused fields are ignored.
 */
export const NodetrailCheckSchema = z
  .object({
    address: z
      .string()
      .optional()
      .describe("The token contract address or mint to check. For the wallet scan, the wallet address."),
    wallet: z.string().optional().describe("The wallet address. Required by the trio scan."),
    chain: z
      .string()
      .optional()
      .describe("The chain of the token or wallet, for example solana or base."),
    currency: z.string().optional().describe("Optional currency parameter for XRP Ledger tokens."),
    coin: z
      .string()
      .optional()
      .describe("A Solana launchpad coin mint. Used by the fee-trail and launch-block checks."),
    payee: z
      .string()
      .optional()
      .describe("The receiving address to check. Required by the pre-trade check and the swap preflight."),
    expected: z
      .string()
      .optional()
      .describe("For the payee check: the address you meant to pay, compared character by character."),
    token: z
      .string()
      .optional()
      .describe("For the payee check: attach a quick token scan of this token. Raises the price to $0.03."),
    baseline_hash: z
      .string()
      .optional()
      .describe("For the drift check: the baseline hash returned by an earlier firewall or drift result."),
  })
  .strict();
