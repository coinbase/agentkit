import { z } from "zod";

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const EVM_HEX_DATA_RE = /^0x(?:[0-9a-fA-F]{2})*$/;
const EVM_RAW_TX_RE = /^0x[0-9a-fA-F]+$/;
const WEI_VALUE_RE = /^\d{1,78}$/;
const SOLANA_PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SOLANA_TX_RE = /^[A-Za-z0-9+/=_-]{1,16384}$/;

export function isValidHttpsUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export const TxCheckSchema = z
  .object({
    chain: z
      .enum(["base", "solana"])
      .default("base")
      .describe("Chain of the unsigned transaction. base or solana."),
    from: z
      .string()
      .refine(
        v => EVM_ADDRESS_RE.test(v) || SOLANA_PUBKEY_RE.test(v),
        "Must be a valid EVM 0x address or Solana base58 public key.",
      )
      .optional()
      .describe("Base sender (0x...), or the Solana signer when signer is omitted."),
    to: z
      .string()
      .regex(EVM_ADDRESS_RE, "Must be a valid EVM 0x address.")
      .optional()
      .describe("Base contract (0x...). Required on Base unless raw is set."),
    data: z
      .string()
      .regex(EVM_HEX_DATA_RE, "Must be even-length 0x-prefixed hex calldata.")
      .max(65538, "Calldata exceeds maximum length.")
      .optional()
      .describe("Base hex calldata. Required on Base unless raw is set."),
    value: z
      .string()
      .regex(WEI_VALUE_RE, "Must be a non-negative integer string in wei.")
      .optional()
      .describe("Base native value in wei."),
    raw: z
      .string()
      .refine(
        v => EVM_RAW_TX_RE.test(v) || SOLANA_TX_RE.test(v),
        "Must be a valid 0x-prefixed hex raw transaction or base64/base58 Solana transaction.",
      )
      .max(16384, "Raw transaction exceeds maximum length.")
      .optional()
      .describe("Base serialized unsigned transaction, or the Solana transaction when tx is omitted."),
    signer: z
      .string()
      .regex(SOLANA_PUBKEY_RE, "Must be a valid Solana base58 public key.")
      .optional()
      .describe("Solana account that would sign."),
    tx: z
      .string()
      .regex(SOLANA_TX_RE, "Must be a valid base64 or base58 unsigned Solana transaction.")
      .optional()
      .describe("Unsigned Solana transaction, base64 or base58."),
  })
  .strip()
  .describe("Check one unsigned transaction. Nothing is signed or broadcast.");

export const DeliveryScoreSchema = z
  .object({
    url: z
      .string()
      .max(2048, "URL exceeds maximum length.")
      .refine(isValidHttpsUrl, "Must be a valid https:// URL without embedded credentials.")
      .describe("https x402 URL to score from 0 to 100. This action does not pay that URL."),
  })
  .strip()
  .describe("Score an x402 URL.");
