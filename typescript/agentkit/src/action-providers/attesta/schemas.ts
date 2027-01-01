import { z } from "zod";

/**
 * Input schema for reading one rental's verdict.
 */
export const GetVerdictSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .describe("The Attesta job id (job_...) or the 32-byte job key (0x...) of the rental"),
  })
  .strict();

/**
 * Input schema for listing recent verdicts.
 */
export const ListVerdictsSchema = z
  .object({
    gpu: z.string().nullable().describe("Optional GPU model to filter by, e.g. H100 or H200"),
    provider: z
      .string()
      .nullable()
      .describe("Optional provider node agent address (0x...) to filter by"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .nullable()
      .describe("How many verdicts to return, 1-100 (default 20)"),
  })
  .strict();

/**
 * Input schema for a quote.
 */
export const QuoteSchema = z
  .object({
    sku: z.string().describe("GPU model, e.g. H100 or H200"),
    gpus: z.number().int().min(1).max(8).describe("Number of GPUs, 1-8"),
    hours: z.number().positive().describe("Rental length in hours"),
    trustClass: z
      .enum(["aggregated", "bonded_attested", "confidential"])
      .nullable()
      .describe("Trust class of the offer (default aggregated)"),
  })
  .strict();

/**
 * Input schema for renting from a quote.
 */
export const RentSchema = z
  .object({
    quoteId: z.string().describe("The quote id (qt_...) returned by attesta_quote"),
    previewId: z
      .string()
      .nullable()
      .describe("The spend preview id (pv_...) from the first call; null on the first call"),
    confirm: z
      .boolean()
      .describe(
        "false on the first call (returns a spend preview); true with previewId to launch the job",
      ),
  })
  .strict();
