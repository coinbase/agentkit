import { z } from "zod";

const WALLET_REGEX = /^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/;
const WALLET_MESSAGE = "Must be a 0x address (40 hex characters) or a Solana address (base58)";

/**
 * Input schema for checking a wallet before paying it
 */
export const CheckPaymentSchema = z
  .object({
    payTo: z
      .string()
      .trim()
      .regex(WALLET_REGEX, WALLET_MESSAGE)
      .describe(
        "The wallet address about to be paid (for example the payTo of an x402 payment request): a 0x address or a Solana address",
      ),
    amountUsd: z
      .number()
      .positive()
      .nullable()
      .describe(
        "Optional amount about to be paid, in US dollars. Larger amounts need a stronger record",
      ),
  })
  .strict();

/**
 * Input schema for checking a bot's record
 */
export const CheckBotSchema = z
  .object({
    agentId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9:._-]+$/, "May only contain letters, digits and : . _ -")
      .describe(
        "The bot to look up: an ERC-8004 registry id such as 'erc8004:8453:1234' (chain id and bot number), or a Keptvow agent id",
      ),
  })
  .strict();

/**
 * Input schema for telling Keptvow whether a payment delivered what was paid for
 */
export const ReportDeliverySchema = z
  .object({
    tx: z
      .string()
      .trim()
      .regex(/^0x[0-9a-fA-F]{64}$/, "Must be 0x followed by 64 hex characters")
      .describe(
        "The transaction hash of the payment you made: 0x followed by 64 hex characters (the PAYMENT-RESPONSE header carries it)",
      ),
    delivered: z
      .boolean()
      .describe(
        "True if the paid request gave you what you paid for, false if you paid and got nothing or a broken answer",
      ),
    payTo: z
      .string()
      .trim()
      .regex(WALLET_REGEX, WALLET_MESSAGE)
      .nullable()
      .describe("Optional: the seller wallet you paid"),
  })
  .strict();
