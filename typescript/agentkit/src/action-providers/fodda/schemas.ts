import { z } from "zod";

/**
 * Configuration options for FoddaActionProvider.
 */
export interface FoddaActionProviderConfig {
  /** Optional Fodda API key (defaults to FODDA_API_KEY env var). When set, bypasses x402 payment. */
  apiKey?: string;
  /** Maximum USDC spend allowed per x402 request (default: 0.1 USDC). */
  maxPaymentUsdc?: number;
}

/**
 * Input schema for listing available Fodda knowledge graphs.
 */
export const FoddaListGraphsSchema = z
  .object({
    query: z
      .string()
      .optional()
      .describe("Optional keyword to filter available Fodda knowledge graphs."),
  })
  .strip();

/**
 * Input schema for searching Fodda knowledge graphs and research reports.
 */
export const FoddaSearchSchema = z
  .object({
    query: z
      .string()
      .min(1, "Query must not be empty")
      .describe("The research question or topic to search for across Fodda intelligence."),
    scope: z
      .enum(["domain", "report"])
      .default("domain")
      .describe(
        "Search scope when graphSlug is omitted: 'domain' for curated consumer/industry trend graphs, or 'report' for structured industry research reports.",
      ),
    graphSlug: z
      .string()
      .regex(/^[a-z0-9-]+$/i, "graphSlug must be alphanumeric with hyphens")
      .optional()
      .describe(
        "Optional specific Fodda graph slug to search within (e.g. 'retail', 'psfk-retail'). Call list_fodda_graphs to discover available slugs.",
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(10)
      .default(5)
      .describe("Maximum number of results to return (1-10, default 5)."),
  })
  .strip();

/**
 * Input schema for consulting a Fodda Human Agent (expert persona grounded in their research graph).
 */
export const FoddaConsultExpertSchema = z
  .object({
    expertSlug: z
      .string()
      .regex(/^[a-z0-9-]+$/i, "expertSlug must be alphanumeric with hyphens")
      .describe("The slug of the Fodda Human Agent to consult (e.g. 'piers-fawkes')."),
    message: z
      .string()
      .min(1, "Message must not be empty")
      .describe("The question or prompt to ask the expert."),
  })
  .strip();
