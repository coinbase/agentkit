import { z } from "zod";

/** Chains supported by TxGuard. */
export const TXGUARD_CHAINS = [
  "base",
  "ethereum",
  "arbitrum",
  "optimism",
  "polygon",
  "bsc",
  "avalanche",
  "zksync",
  "linea",
  "scroll",
  "gnosis",
  "unichain",
  "solana",
] as const;

/** A chain supported by TxGuard. */
export type TxGuardChain = (typeof TXGUARD_CHAINS)[number];

const chain = z
  .enum(TXGUARD_CHAINS)
  .optional()
  .describe("Chain to check. Omit to use the agent's wallet network.");

const value = z
  .string()
  .regex(/^(?:[0-9]+|0x[0-9a-fA-F]+)$/, "Must be a decimal or hexadecimal integer")
  .optional()
  .describe("Native currency value in wei, as a decimal or hexadecimal string. Defaults to 0.");

const data = z
  .string()
  .regex(/^0x(?:[0-9a-fA-F]{2})*$/, "Must be 0x-prefixed hexadecimal calldata")
  .optional()
  .describe("0x-prefixed EVM calldata. Defaults to 0x for a plain native transfer.");

const address = z.string().min(1).describe("EVM address or Solana address");

/** Input for simulating an unsigned transaction. */
export const PreflightTxSchema = z
  .object({
    chain,
    from: address
      .optional()
      .describe("EVM sender address. Defaults to the agent's wallet address."),
    to: address.optional().describe("EVM recipient or contract address. Required for EVM."),
    data,
    value,
    transaction: z
      .string()
      .min(1)
      .optional()
      .describe("Base64-encoded serialized Solana transaction. Required for Solana."),
  })
  .strict();

/** Input for screening a token. */
export const CheckTokenSchema = z
  .object({
    chain,
    token: address.describe("ERC-20 contract address or Solana token mint address"),
    amountNative: value.describe("Optional native test buy amount in wei for EVM tokens."),
  })
  .strict();

/** Input for screening EIP-712 typed data. */
export const CheckTypedDataSchema = z
  .object({
    chain,
    typedData: z
      .string()
      .min(2)
      .describe(
        "The EIP-712 payload serialized as a JSON string, containing domain, types, primaryType and message.",
      ),
    signer: address.optional().describe("Signer address. Defaults to the agent's wallet address."),
    expectedSpender: address
      .optional()
      .describe("Optional spender address that the approval is expected to authorize."),
  })
  .strict();

/** Input for screening an address. */
export const CheckAddressSchema = z
  .object({
    chain,
    address: address.describe("Wallet or contract address to screen"),
  })
  .strict();

/** Input for checking a transaction against the developer-configured policy. */
export const WalletGuardSchema = z
  .object({
    chain,
    to: address.describe("EVM recipient or contract address"),
    data,
    value,
    token: address.optional().describe("Optional ERC-20 token involved in the transaction"),
  })
  .strict();

/** Input for simulating and conditionally sending an EVM transaction. */
export const SafeSendTransactionSchema = z
  .object({
    to: address.describe("EVM recipient or contract address"),
    data,
    value,
  })
  .strict();
