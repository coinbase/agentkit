import { z } from "zod";

/**
 * Configuration options for AgentshieldActionProvider.
 */
export interface AgentshieldConfig {
  /**
   * Maximum USDC the provider may pay for a single check.
   * Default: 0.05 (or AGENTSHIELD_MAX_PAYMENT_USDC env var).
   */
  maxPaymentUsdc?: number;

  /**
   * Value sent in the `x-agent-ref` header so calls made through AgentKit can be told apart
   * in the service logs. Default: "agentkit".
   */
  agentRef?: string;
}

export const PayeeCheckSchema = z
  .object({
    country: z
      .string()
      .nullable()
      .describe(
        "Register country of the company number, ISO 3166-1 alpha-2 (e.g. GB, FR, NO). Use together with number.",
      ),
    number: z
      .string()
      .nullable()
      .describe("Company number in the format of that country's official register"),
    vatid: z.string().nullable().describe("EU VAT id with country prefix (e.g. DE136695976)"),
    lei: z.string().nullable().describe("20-character Legal Entity Identifier"),
    name: z
      .string()
      .nullable()
      .describe("Company name as written on the invoice, compared with the official name"),
    iban: z.string().nullable().describe("Beneficiary IBAN"),
  })
  .describe("Check a company payee before it is paid");

export const TransferCheckSchema = z
  .object({
    iban: z.string().describe("Beneficiary IBAN"),
    bic: z.string().nullable().describe("Beneficiary BIC"),
    amount: z.string().nullable().describe("Decimal amount, e.g. 12.50"),
    currency: z.string().nullable().describe("ISO 4217 currency code, e.g. EUR"),
    reference: z.string().nullable().describe("Remittance text"),
    name: z.string().nullable().describe("Beneficiary name"),
  })
  .describe("Check bank transfer fields before money moves");

export const InvoiceCheckSchema = z
  .object({
    net: z.string().describe("Net amount, decimal string, e.g. 100.00"),
    vat: z.string().nullable().describe("VAT amount, decimal string, e.g. 19.00"),
    gross: z.string().describe("Gross amount, decimal string, e.g. 119.00"),
    rate: z
      .string()
      .nullable()
      .describe("VAT rate in percent. Defaults to the standard rate of the seller country"),
    country: z
      .string()
      .nullable()
      .describe("Seller country, ISO 3166-1 alpha-2, used for the standard VAT rate"),
  })
  .describe("Check invoice amounts before an invoice is paid or sent");
