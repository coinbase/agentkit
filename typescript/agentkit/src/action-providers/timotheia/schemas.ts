import { z } from "zod";

const addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "a 0x address (40 hex characters)");
const deal = {
  payee: addr.describe("Wallet of the agent that gets paid."),
  amount: z.string().describe('Amount of the chain stablecoin in whole units, e.g. "5".'),
  block: z
    .enum([
      "arbiter_escrow",
      "two_of_three",
      "panel",
      "optimistic",
      "confirmed_with_cooling",
      "milestones",
    ])
    .optional()
    .describe(
      "Which Timotheia block (condition set). Default: arbiter_escrow when an arbiter is given, otherwise optimistic (paid automatically unless the payer objects in the window).",
    ),
  arbiter: addr
    .optional()
    .describe(
      "Third-party wallet that confirms delivery (arbiter_escrow, two_of_three, milestones, confirmed_with_cooling).",
    ),
  terms: z
    .string()
    .optional()
    .describe("The deal in plain words. Its hash is stored on the chain."),
  expiryHours: z
    .number()
    .positive()
    .optional()
    .describe("Hours until the payer can be refunded if the conditions are not met. Default 72."),
  windowHours: z
    .number()
    .positive()
    .optional()
    .describe("optimistic / confirmed_with_cooling: objection or veto window in hours."),
  milestones: z
    .number()
    .int()
    .min(2)
    .max(8)
    .optional()
    .describe("milestones: number of steps, 2 to 8."),
};

export const PreviewDealSchema = z
  .object(deal)
  .strip()
  .describe("Exact terms of a Timotheia deal to preview. Nothing is sent.");
export const SettleSchema = z
  .object({
    ...deal,
    token: z
      .string()
      .describe(
        "The token returned by preview_deal for exactly these parameters. Pass it only after the user has seen the summary and agreed.",
      ),
  })
  .strip()
  .describe("Lock funds for another agent in a Timotheia agreement.");
export const ConfirmSchema = z
  .object({
    agreementId: z.string().describe("The agreement id."),
    action: z
      .enum(["confirm", "object", "release", "refund"])
      .describe(
        "confirm: attest or vote. object: use the veto window. release / refund: when the contract allows it.",
      ),
  })
  .strip()
  .describe("Act on a Timotheia agreement with this wallet.");
export const StatusSchema = z
  .object({ agreementId: z.string().describe("The agreement id.") })
  .strip()
  .describe("Where an agreement stands, read from the chain by the Timotheia API.");
export const CheckAgentSchema = z
  .object({ wallet: addr.describe("The wallet to check.") })
  .strip()
  .describe(
    "A wallet's record on Timotheia (settled deals, reputation). Call before you fund or serve an unknown agent.",
  );
