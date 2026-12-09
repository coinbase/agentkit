import { z } from "zod";
import { SAFETOCALL_MAX_DAYS } from "./constants";

/**
 * Input schema for the check_contract_before_send action.
 */
export const CheckContractBeforeSendSchema = z
  .object({
    address: z
      .string()
      .regex(/^0x[0-9a-fA-F]{40}$/, "Invalid address format")
      .describe("The contract address to check (0x followed by 40 hex characters)"),
    chainId: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "EVM chain id of the contract, e.g. 1 (Ethereum), 8453 (Base), 42161 (Arbitrum One), 10 (Optimism), 137 (Polygon), 56 (BSC). When omitted, the chain id of the connected wallet's network is used",
      ),
    days: z
      .number()
      .int()
      .min(1)
      .max(SAFETOCALL_MAX_DAYS)
      .optional()
      .describe("Look-back window in days for recent code changes (1-365, server default 7)"),
  })
  .strip()
  .describe("Input schema for checking a contract with SafeToCall");
