import { z } from "zod";

const usdcAmount = (description: string) =>
  z
    .string()
    .regex(/^\d+(\.\d{1,6})?$/, "USDC amount as a decimal string with at most 6 decimals")
    .describe(description);

/**
 * Input schema for the free QEDFY status action.
 */
export const QedfyStatusSchema = z.object({}).describe("No parameters required");

/**
 * Input schema for the free, local max-safe-payout computation.
 */
export const QedfyMaxSafePayoutSchema = z
  .object({
    reserveUsdc: usdcAmount("Current treasury USDC balance, e.g. '100000'"),
    floorUsdc: usdcAmount("Minimum USDC that must remain in the treasury, e.g. '20000'"),
  })
  .strip()
  .describe("Instructions for computing the largest payout that keeps the treasury floor");

/**
 * Input schema for the paid pre-execution check.
 */
export const QedfyPreflightCheckSchema = z
  .object({
    reserveUsdc: usdcAmount("Current treasury USDC balance, e.g. '100000'"),
    floorUsdc: usdcAmount("Minimum USDC that must remain after the payout, e.g. '20000'"),
    payoutUsdc: usdcAmount("The USDC payout the agent intends to send, e.g. '90000'"),
  })
  .strip()
  .describe("Instructions for a signed ALLOW/BLOCK check before sending a USDC payout");

/**
 * Configuration options for the QEDFY action provider.
 */
export interface QedfyConfig {
  /** Base URL for free reads (status). Default: https://api.qedfy.com */
  apiUrl?: string;
  /** Base URL for paid checks. Default: the QEDFY enclave, https://p8090.m357.opf-mainnet-rofl-35.rofl.app */
  payUrl?: string;
  /** Seconds a signed payment is re-sent (same signature, never re-signed) on 202/502/503/504 or a network error. Default: 90 */
  paymentWaitSeconds?: number;
  /** Delay between re-sends in milliseconds. Default: 5000 */
  retryDelayMs?: number;
  /** Refuse any 402 offer above this many USDC atoms. Default and hard maximum: 250000 (0.25 USDC). */
  maxPriceAtoms?: bigint;
}
