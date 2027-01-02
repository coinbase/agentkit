import { z } from "zod";

const EVM_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;
// EVM (0x + 40 hex), Solana (base58 32-44 chars), or XRPL classic address (r + 24-34 base58 chars)
const PAYEE_ADDRESS_REGEX =
  /^(0x[a-fA-F0-9]{40}|[1-9A-HJ-NP-Za-km-z]{32,44}|r[1-9A-HJ-NP-Za-km-z]{24,34})$/;
const DECIMAL_AMOUNT_REGEX = /^\d+(?:\.\d+)?$/;
const BYTES32_HEX_REGEX = /^0x[0-9a-fA-F]{64}$/;
const HEX_DATA_REGEX = /^0x([0-9a-fA-F]{2})*$/;

/**
 * Strict HTTPS-only URL schema (rejects http:, file:, javascript:, ftp:, etc.).
 */
const HttpsUrlSchema = z
  .string()
  .url()
  .refine(
    u => {
      try {
        return new URL(u).protocol === "https:";
      } catch {
        return false;
      }
    },
    { message: "URL must use the https:// scheme." },
  );

/**
 * Positive decimal amount string (rejects negatives, zero, NaN, and non-numeric strings).
 */
const PositiveDecimalAmountSchema = z
  .string()
  .regex(DECIMAL_AMOUNT_REGEX, "Amount must be a decimal number string (e.g. '12.50').")
  .refine(v => Number(v) > 0, { message: "Amount must be greater than zero." });

const PayeeAddressSchema = z
  .string()
  .regex(
    PAYEE_ADDRESS_REGEX,
    "Payee must be a valid EVM (0x...), Solana (base58), or XRPL (r...) address.",
  );

// Printable ASCII only: rejects CR, LF, NUL, other control characters, and non-ASCII,
// so the value is safe to forward as the PAYMENT-SIGNATURE HTTP header.
const HEADER_SAFE_REGEX = /^[\x20-\x7e]+$/;

const PaymentSignatureField = z
  .string()
  .min(1)
  .regex(
    HEADER_SAFE_REGEX,
    "paymentSignature must not contain newlines, control characters, or non-ASCII characters.",
  )
  .optional()
  .describe(
    "Optional signed x402 v2 PAYMENT-SIGNATURE header value when retrying a paid call after HTTP 402.",
  );

/**
 * Input schema for Spec72 Pay Guard (payment mode or x402 endpoint mode).
 */
export const PayGuardSchema = z
  .object({
    agent_id: z
      .string()
      .min(1)
      .max(128)
      .optional()
      .describe("Caller-chosen agent identifier (1-128 chars)."),
    network: z
      .enum(["base", "solana", "xrpl", "polygon", "arbitrum", "optimism", "base-sepolia"])
      .optional()
      .describe("Payment network for payment mode."),
    payee: PayeeAddressSchema.optional().describe(
      "Destination address of the payment being checked.",
    ),
    amount: PositiveDecimalAmountSchema.optional().describe(
      "Positive decimal payment amount, e.g. '12.50'.",
    ),
    currency: z
      .enum(["USDC", "RLUSD", "XRP"])
      .optional()
      .describe("Currency symbol for payment mode."),
    token: z
      .string()
      .optional()
      .describe("Optional token contract or mint to verify against the official asset."),
    idempotency_key: z
      .string()
      .optional()
      .describe("Optional idempotency key to detect duplicate payments."),
    policy: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        "Optional inline policy (per_payment_cap, period_cap, payee_allowlist, payee_blocklist).",
      ),
    endpoint_url: HttpsUrlSchema.optional().describe(
      "Endpoint mode: public https:// URL of the x402 endpoint to probe once without paying.",
    ),
    expected_amount: PositiveDecimalAmountSchema.optional().describe(
      "Endpoint mode: expected positive USDC amount, e.g. '0.03'.",
    ),
    expected_pay_to: PayeeAddressSchema.optional().describe(
      "Endpoint mode: expected payTo destination address.",
    ),
    expected_network: z
      .string()
      .optional()
      .describe("Endpoint mode: expected network (e.g. 'base', 'eip155:8453', 'solana')."),
    max_amount: PositiveDecimalAmountSchema.optional().describe(
      "Endpoint mode: maximum positive USDC amount you accept.",
    ),
    method: z
      .enum(["GET", "POST"])
      .optional()
      .describe("Endpoint mode: HTTP method for the unpaid probe."),
    paymentSignature: PaymentSignatureField,
  })
  .strip()
  .refine(data => Boolean(data.endpoint_url || (data.payee && data.amount)), {
    message: "Provide either endpoint_url (endpoint mode) or payee + amount (payment mode).",
  });

const TxObjectSchema = z
  .object({
    from: z.string().regex(EVM_ADDRESS_REGEX, "tx.from must be a valid 0x EVM address").optional(),
    to: z.string().regex(EVM_ADDRESS_REGEX, "tx.to must be a valid 0x EVM address").optional(),
    data: z
      .string()
      .regex(HEX_DATA_REGEX, "tx.data must be valid even-length 0x hex bytes")
      .optional(),
    value: z.union([z.string(), z.number()]).optional(),
  })
  .strip();

/**
 * Input schema for Spec72 TX Check (pre-sign EVM transaction / EIP-712 / ERC-4337 / EIP-7702).
 */
export const TxCheckSchema = z
  .object({
    chain_id: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("EVM chain ID (e.g. 8453 for Base, 1 for Ethereum)."),
    tx: TxObjectSchema.optional().describe(
      "Unsigned EVM transaction object (from, to, data, value).",
    ),
    typed_data: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("EIP-712 typed data payload to inspect before signing."),
    sign_hash: z
      .string()
      .regex(BYTES32_HEX_REGEX, "sign_hash must be a 32-byte 0x hex string (64 hex chars).")
      .optional()
      .describe("Optional 32-byte hash being signed (0x + 64 hex chars)."),
    user_op: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("Optional ERC-4337 UserOperation (v0.6, v0.7, or v0.8) to decode and check."),
    entry_point: z
      .string()
      .regex(EVM_ADDRESS_REGEX, "entry_point must be a valid 0x EVM address")
      .optional()
      .describe("EntryPoint contract address for ERC-4337 UserOperation."),
    authorization_list: z
      .array(z.record(z.string(), z.unknown()))
      .max(8)
      .optional()
      .describe("Optional EIP-7702 authorizations about to be signed (max 8)."),
    expected: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("Optional expected spender, recipient, or cap assertions."),
    paymentSignature: PaymentSignatureField,
  })
  .strip()
  .refine(
    data =>
      Boolean(
        data.tx ||
          data.typed_data ||
          data.user_op ||
          (data.authorization_list && data.authorization_list.length > 0),
      ),
    {
      message: "Provide at least one of tx, typed_data, user_op, or authorization_list.",
    },
  );

/**
 * Input schema for Spec72 Address Risk screening.
 */
export const AddressRiskSchema = z
  .object({
    address: z
      .string()
      .regex(EVM_ADDRESS_REGEX, "address must be a valid 0x EVM address")
      .describe("EVM address (0x...) to screen for sanctions, drainer, or phishing risk."),
    chain_id: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Optional EVM chain ID (defaults to 8453 Base)."),
    paymentSignature: PaymentSignatureField,
  })
  .strip();

/**
 * Input schema for Spec72 Token Risk pre-swap ERC-20 simulation.
 */
export const TokenRiskSchema = z
  .object({
    token: z
      .string()
      .regex(EVM_ADDRESS_REGEX, "token must be a valid 0x ERC-20 contract address")
      .describe("ERC-20 contract address (0x...) to simulate before swapping or accepting."),
    chain_id: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("EVM chain ID (8453 Base default, or 1 Ethereum)."),
    amount_wei: z
      .string()
      .regex(/^\d+$/, "amount_wei must be an unsigned integer string")
      .optional()
      .describe("Optional simulated buy size in wei."),
    paymentSignature: PaymentSignatureField,
  })
  .strip();

/**
 * Input schema for Spec72 Prompt Firewall (prompt-injection check).
 */
export const PromptFirewallSchema = z
  .object({
    text: z
      .string()
      .max(200_000)
      .refine(s => s.trim().length > 0, {
        message: "text must not be empty or whitespace-only.",
      })
      .optional()
      .describe("Untrusted text to scan for prompt injection (max 200,000 chars)."),
    url: HttpsUrlSchema.optional().describe(
      "Public https:// URL to fetch and scan instead of inline text.",
    ),
    tools: z
      .array(z.record(z.string(), z.unknown()))
      .max(500)
      .optional()
      .describe("MCP tools/list entries or function definitions to scan for tool poisoning."),
    source: z
      .enum(["user", "tool_result", "web", "email", "document", "other"])
      .optional()
      .describe("Source category of the untrusted input."),
    paymentSignature: PaymentSignatureField,
  })
  .strip()
  .refine(data => Boolean(data.text || data.url || (data.tools && data.tools.length > 0)), {
    message: "Provide at least one of text, url, or tools.",
  });
