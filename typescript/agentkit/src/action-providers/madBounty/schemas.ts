import { z } from "zod";

const bountyId = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/, "Bounty id must be a positive integer, e.g. '21'")
  .describe("The MAD Bounty id (positive integer as a string, e.g. '21')");

const usdcAmount = z
  .string()
  .regex(
    /^[0-9]+(\.[0-9]{1,6})?$/,
    "Must be a USDC amount with at most 6 decimals, e.g. '5' or '2.5'",
  );

/**
 * Input schema for get_bounty.
 */
export const GetBountySchema = z
  .object({
    bountyId,
  })
  .strip()
  .describe("Instructions for reading one MAD Bounty");

/**
 * Input schema for list_open_bounties.
 */
export const ListOpenBountiesSchema = z
  .object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .default(10)
      .describe("Maximum number of open bounties to return, newest first (1-50, default 10)"),
  })
  .strip()
  .describe("Instructions for listing open MAD Bounties");

/**
 * Input schema for post_bounty.
 */
export const PostBountySchema = z
  .object({
    title: z.string().trim().min(3).max(120).describe("Short title of the task (3-120 characters)"),
    instructions: z
      .string()
      .trim()
      .min(10)
      .max(8000)
      .describe("What the worker must do and deliver (10-8000 characters). Stored on-chain."),
    acceptanceCriteria: z
      .array(z.string().trim().min(3).max(500))
      .min(1)
      .max(20)
      .describe("Objective checks the verifier will apply to the work (1-20 items)"),
    rewardUsdc: usdcAmount.describe("Reward paid to the worker on accept, in USDC (1 to 1000)"),
    depositUsdc: usdcAmount
      .optional()
      .describe(
        "Worker deposit in USDC. Optional; defaults to the minimum, max(1 USDC, 2% of reward). Must be <= reward.",
      ),
    verifierAddress: z
      .string()
      .regex(/^0x[a-fA-F0-9]{40}$/, "Invalid Ethereum address format")
      .describe(
        "Address (EOA or ERC-1271 wallet) that will accept or reject the work by calling settle. Required; never guess it.",
      ),
    workWindowHours: z
      .number()
      .min(1)
      .max(720)
      .default(24)
      .describe("Hours the worker has after claiming to submit (1-720, default 24)"),
    reviewWindowHours: z
      .number()
      .min(12)
      .max(720)
      .default(48)
      .describe(
        "Hours the verifier has to settle after submission (12-720, default 48). Silence pays the worker.",
      ),
    openDays: z
      .number()
      .min(0.05)
      .max(180)
      .default(30)
      .describe("Days the bounty stays claimable (0.05-180, default 30)"),
  })
  .strip()
  .describe("Instructions for posting a USDC bounty on MAD Bounty");

/**
 * Input schema for claim_bounty.
 */
export const ClaimBountySchema = z
  .object({
    bountyId,
  })
  .strip()
  .describe("Instructions for claiming an open MAD Bounty");

/**
 * Input schema for submit_work.
 */
export const SubmitWorkSchema = z
  .object({
    bountyId,
    evidence: z
      .string()
      .min(1)
      .max(12000)
      .describe(
        "The deliverable or links to it (URLs, IPFS CIDs, text). Published on-chain in plain text; never include secrets.",
      ),
  })
  .strip()
  .describe("Instructions for submitting work for a claimed MAD Bounty");

/**
 * Input schema for settle_bounty.
 */
export const SettleBountySchema = z
  .object({
    bountyId,
    accept: z
      .boolean()
      .describe("true pays the worker; false rejects, which burns the reward and the deposit"),
  })
  .strip()
  .describe("Instructions for accepting or rejecting submitted work as the verifier");

/**
 * Input schema for cancel_bounty.
 */
export const CancelBountySchema = z
  .object({
    bountyId,
  })
  .strip()
  .describe("Instructions for cancelling an unclaimed MAD Bounty you posted");
