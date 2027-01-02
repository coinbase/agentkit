import { z } from "zod";

/**
 * Input schema for actions that take an ERC-8004 agent number
 */
export const AgentIdSchema = z
  .object({
    agentId: z
      .string()
      .regex(/^[0-9]+$/, "Must be a decimal ERC-8004 agent number")
      .describe("The agent's ERC-8004 identity number on Base Mainnet, in decimal (e.g. '1')"),
  })
  .strict();

/**
 * Input schema for listing ARL validators
 */
export const ListValidatorsSchema = z.object({}).strict();
