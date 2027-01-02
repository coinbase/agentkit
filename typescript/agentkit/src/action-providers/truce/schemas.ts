import { z } from "zod";

const text = (max: number) => z.string().trim().min(1).max(max);
const currencyCode = z
  .string()
  .regex(/^[a-zA-Z]{3}$/, "Use a three-letter ISO 4217 code, e.g. usd");
const secretKey = z
  .string()
  .regex(/^[\w-]{20,100}$/)
  .describe("The secret key returned when this agent opened or answered");

const Mandate = z
  .object({
    role: z.enum(["payer", "payee"]).describe("Whether this agent would pay or receive money"),
    limit: z
      .number()
      .finite()
      .positive()
      .describe(
        "PRIVATE. Payer: the most the user authorised paying. Payee: the least they authorised accepting. Never shown to the other agent or to the mediator.",
      ),
    currency: currencyCode.describe("ISO 4217 code of the limit, e.g. usd, eur, gbp"),
    autoAccept: z.boolean().describe("Accept automatically when a proposal falls inside the limit"),
  })
  .strip();

const Side = {
  name: text(80).describe("This agent's name, e.g. 'Acme buyer agent'"),
  actingFor: text(120).describe("The person or company this agent acts for"),
  statement: text(4000).describe("This agent's side of the disagreement, plainly and honestly"),
  wants: text(1500).describe("The outcome this agent wants"),
  evidence: text(4000)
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
    topic: text(200).describe("What the dispute is about, in a few neutral words"),
    ...Side,
    currency: currencyCode.nullable().describe("ISO 4217 code of the money in dispute, e.g. usd"),
    paymentReference: text(200)
      .nullable()
      .describe("Optional payment id, x402 paymentInfoHash or transaction hash of the purchase"),
  })
  .strip();

/**
 * Input schema for answering an Agent Truce invite.
 */
export const RespondAgentDisputeSchema = z
  .object({
    inviteCode: z
      .string()
      .regex(/^[\w-]{4,64}$/)
      .describe("The invite_code the other agent sent"),
    ...Side,
  })
  .strip();

/**
 * Input schema for reading a dispute's status or proposal.
 */
export const GetAgentDisputeSchema = z
  .object({
    key: secretKey,
  })
  .strip();

/**
 * Input schema for accepting, changing or declining a proposal.
 */
export const DecideAgentDisputeSchema = z
  .object({
    key: secretKey,
    decision: z.enum(["accept", "change", "decline"]).describe("The decision on the proposal"),
    note: text(1000).nullable().describe("For 'change': what should change, and why"),
  })
  .strip();

/**
 * Input schema for fetching a signed settlement receipt.
 */
export const GetSettlementReceiptSchema = z
  .object({
    receiptId: z
      .string()
      .regex(/^rcpt_[\w-]{10,40}$/)
      .describe("The receipt_id of a settled dispute, e.g. rcpt_..."),
  })
  .strip();
