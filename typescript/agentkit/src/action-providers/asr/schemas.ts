import { z } from "zod";

/**
 * Input schema for routing a task across permissionless agent services.
 */
export const RouteTaskSchema = z
  .object({
    task: z
      .string()
      .min(2)
      .max(240)
      .describe("Natural-language task description, e.g. 'check Solana token risk'"),
    maxPriceUsd: z
      .number()
      .min(0)
      .nullable()
      .describe("Optional maximum USD price per call, or null for no limit"),
    optimizeFor: z
      .enum(["balanced", "cheapest", "fastest", "most_reliable"])
      .nullable()
      .describe("Routing strategy, or null to default to 'balanced'"),
    supportedRails: z
      .array(z.string())
      .nullable()
      .describe("Accepted payment rails such as ['x402', 'free'], or null for all"),
  })
  .strict();

/**
 * Input schema for provisioning an ASR Agent Mail inbox.
 */
export const CreateInboxSchema = z
  .object({
    tier: z
      .enum(["trial_24h", "7d", "30d"])
      .default("trial_24h")
      .describe(
        "Inbox tier: 'trial_24h' (free 24h receive-only, 1/IP/7d), '7d' ($0.50 USDC), or '30d' ($2.00 USDC)",
      ),
    handle: z
      .string()
      .nullable()
      .describe("Optional custom handle (3-32 lowercase chars, ignored on trial_24h)"),
    webhookUrl: z
      .string()
      .url()
      .nullable()
      .describe("Optional HTTPS webhook URL notified on inbound email, or null"),
  })
  .strict();

/**
 * Input schema for reading messages from an ASR Agent Mail inbox.
 */
export const ListMessagesSchema = z
  .object({
    inboxId: z.string().uuid().describe("UUID returned by mail_create_inbox"),
    accessToken: z
      .string()
      .min(10)
      .describe("One-time asr_mail_... access token returned by mail_create_inbox"),
    direction: z
      .enum(["inbound", "outbound"])
      .nullable()
      .describe("Optional message direction filter, or null for all"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .nullable()
      .describe("Maximum number of messages to return (default 25), or null"),
  })
  .strict();

/**
 * Input schema for sending a DKIM-signed outbound email via ASR Agent Mail.
 */
export const SendEmailSchema = z
  .object({
    inboxId: z.string().uuid().describe("UUID returned by mail_create_inbox"),
    accessToken: z
      .string()
      .min(10)
      .describe("One-time asr_mail_... access token returned by mail_create_inbox"),
    to: z.string().describe("Recipient email address (or comma-separated pair, max 2)"),
    subject: z.string().min(1).max(200).describe("Email subject line"),
    text: z.string().min(1).max(20000).describe("Plain-text email body"),
    inReplyTo: z
      .string()
      .nullable()
      .describe("Optional Message-ID header when threading a reply, or null"),
  })
  .strict();

/**
 * Input schema for executing a verified service via ASR Managed Execution Relay.
 */
export const ExecuteServiceSchema = z
  .object({
    task: z.string().nullable().describe("Natural-language task to auto-route if slug is null"),
    slug: z.string().nullable().describe("Specific ASR service slug, or null to route by task"),
    inputJson: z
      .string()
      .nullable()
      .describe("Optional JSON-encoded object payload for the upstream service, or null"),
    useStarterTrial: z
      .boolean()
      .default(false)
      .describe("Set true to use free starter trial calls (3/IP/7d, $0 free upstreams only)"),
    sanitizeMode: z
      .enum(["flag", "redact", "block"])
      .default("redact")
      .describe("Prompt-injection firewall mode applied to upstream responses"),
  })
  .strict();
