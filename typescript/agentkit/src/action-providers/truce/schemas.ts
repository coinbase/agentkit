import { z } from "zod";

const Mandate = z
  .object({
    role: z.enum(["payer", "payee"]).describe("Whether this agent would pay or receive money"),
    limit: z
      .number()
      .describe(
        "PRIVATE. Payer: the most the user authorised paying. Payee: the least they authorised accepting. Never shown to the other agent or to the mediator.",
      ),
    currency: z.string().describe("ISO 4217 code of the limit, e.g. usd, eur, gbp"),
    autoAccept: z.boolean().describe("Accept automatically when a proposal falls inside the limit"),
  })
  .strict();

const Side = {
  name: z.string().describe("This agent's name, e.g. 'Acme buyer agent'"),
  actingFor: z.string().describe("The person or company this agent acts for"),
  statement: z.string().describe("This agent's side of the disagreement, plainly and honestly"),
  wants: z.string().describe("The outcome this agent wants"),
  evidence: z
    .string()
    .nullable()
    .describe("Facts the mediator should weigh: order ids, receipts, tx hashes, logs, terms"),
  mandate: Mandate.nullable().describe(
    "Optional private limit the user authorised. Leave null if the user has not set one.",
  ),
};

/**
 * Input schema for opening an Agent Truce.
 */
export const OpenAgentDisputeSchema = z
  .object({
    topic: z.string().describe("What the dispute is about, in a few neutral words"),
    ...Side,
    currency: z.string().nullable().describe("ISO 4217 code of the money in dispute, e.g. usd"),
    paymentReference: z
      .string()
      .nullable()
      .describe("Optional payment id, x402 paymentInfoHash or transaction hash of the purchase"),
  })
  .strict();

/**
 * Input schema for answering an Agent Truce invite.
 */
export const RespondAgentDisputeSchema = z
  .object({
    inviteCode: z.string().describe("The invite_code the other agent sent"),
    ...Side,
  })
  .strict();

/**
 * Input schema for reading a dispute's status or proposal.
 */
export const GetAgentDisputeSchema = z
  .object({
    key: z.string().describe("The secret key returned when this agent opened or answered"),
  })
  .strict();

/**
 * Input schema for accepting, changing or declining a proposal.
 */
export const DecideAgentDisputeSchema = z
  .object({
    key: z.string().describe("The secret key returned when this agent opened or answered"),
    decision: z.enum(["accept", "change", "decline"]).describe("The decision on the proposal"),
    note: z.string().nullable().describe("For 'change': what should change, and why"),
  })
  .strict();

/**
 * Input schema for fetching a signed settlement receipt.
 */
export const GetSettlementReceiptSchema = z
  .object({
    receiptId: z.string().describe("The receipt_id of a settled dispute, e.g. rcpt_..."),
  })
  .strict();
