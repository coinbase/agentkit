import { z } from "zod";

const EvmAddress = z.string().regex(/^0x[a-fA-F0-9]{40}$/, "address must be a 0x EVM address");

const TokenAddress = z
  .string()
  .refine(
    value => /^0x[a-fA-F0-9]{40}$/.test(value) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value),
    "token_address must be a 0x token contract address (base/ethereum) or a base58 mint address (solana)",
  );

const HttpsUrl = (message: string) =>
  z
    .string()
    .url(message)
    .refine(value => value.startsWith("https://"), "URL must use https://");

/**
 * Input schema for the Pre-Trade Guard action — mirrors StallRow's real
 * request contract (POST /v1/preflight, the successor to the retired
 * /v1/pre-trade-guard route):
 *
 *   { "url": "https://..." }  or  { "origin": "https://..." }
 *
 * Exactly one target is named: a single endpoint URL, or a seller
 * origin (scheme + host) to preflight as a whole.
 */
export const PreTradeGuardSchema = z
  .object({
    url: HttpsUrl("url must be a full URL")
      .optional()
      .describe("The x402 endpoint URL you are about to pay (https://...)"),
    origin: HttpsUrl("origin must be a full URL")
      .optional()
      .describe(
        "The seller origin (scheme + host, https://...) to preflight instead of one endpoint",
      ),
  })
  .strip()
  .refine(value => (value.url === undefined) !== (value.origin === undefined), {
    message: "name exactly one target: url or origin",
  })
  .describe("Instructions for preflighting an x402 endpoint or seller origin before paying it");

export type PreTradeGuardArgs = z.infer<typeof PreTradeGuardSchema>;

/**
 * Input schema for the Counterparty Report action — mirrors StallRow's
 * real request contract (POST /v1/counterparty-report):
 *
 *   { "pay_to": "0x...", "token_address"?, "chain"?, "service_url"? }
 */
export const CounterpartyReportSchema = z
  .object({
    pay_to: EvmAddress.describe("The seller's payTo address (0x...)"),
    token_address: TokenAddress.optional().describe(
      "Optional token contract for the Token Verdict leg",
    ),
    chain: z.string().default("base").describe("Chain for the Token Verdict leg (default base)"),
    service_url: HttpsUrl("service_url must be a full URL")
      .optional()
      .describe("Optional service endpoint URL for the LockSmith audit leg"),
  })
  .strip()
  .describe("Instructions for a full counterparty report on a seller");

export type CounterpartyReportArgs = z.infer<typeof CounterpartyReportSchema>;

/**
 * Input schema for the Receipt Verifier action — mirrors StallRow's real
 * request contract (POST /v1/receipt-verify):
 *
 *   { "tx_hash": "0x<64 hex>" }
 */
export const ReceiptVerifySchema = z
  .object({
    tx_hash: z
      .string()
      .regex(/^0x[a-fA-F0-9]{64}$/, "tx_hash must be 0x + 64 hex characters")
      .describe("Base transaction hash to verify (0x + 64 hex)"),
  })
  .strip()
  .describe("Instructions for verifying a Base payment receipt");

export type ReceiptVerifyArgs = z.infer<typeof ReceiptVerifySchema>;
