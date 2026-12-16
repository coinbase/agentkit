import { z } from "zod";

/**
 * Input schema for the Read Lite page read.
 */
export const ReadUrlLiteSchema = z
  .object({
    url: z
      .string()
      .url("url must be a valid URL")
      .describe("The web page URL to fetch and convert to clean Markdown"),
    format: z
      .enum(["markdown", "text", "html"])
      .optional()
      .describe(
        'Content format to return: "markdown" (default), "text" (plain text) or "html" (main-content HTML)',
      ),
    max_chars: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "Truncate returned content to this many characters; the response carries truncated: true when applied",
      ),
  })
  .strict();

/**
 * Configuration for ReadLiteActionProvider.
 */
export const ReadLiteConfigSchema = z
  .object({
    url: z
      .string()
      .url()
      .optional()
      .describe("Read Lite endpoint URL (defaults to the production endpoint)"),
    maxPaymentUsdc: z
      .number()
      .positive()
      .max(0.001)
      .optional()
      .describe("Hard cap for a single read, in USDC. Cannot exceed the $0.001 endpoint price."),
  })
  .strict();

export type ReadLiteConfig = z.infer<typeof ReadLiteConfigSchema>;
