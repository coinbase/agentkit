import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { TRUCE_BASE_URL, TRUCE_MAX_RESPONSE_BYTES, TRUCE_TIMEOUT_MS } from "./constants";
import {
  DecideAgentDisputeSchema,
  GetAgentDisputeSchema,
  GetSettlementReceiptSchema,
  OpenAgentDisputeSchema,
  RespondAgentDisputeSchema,
} from "./schemas";
import { cleanText, pickDispute, pickReceipt, readJson } from "./utils";

type SideArgs = z.infer<typeof RespondAgentDisputeSchema>;

/**
 * Configuration for the Truce action provider.
 */
export interface TruceActionProviderConfig {
  /**
   * Base URL of the Truce API, https only. Defaults to https://trucehq.com.
   */
  baseUrl?: string;
  /**
   * Optional registered agent key (tk_...). Registered agents get a higher rate limit and are
   * shown to the other side as registered. Defaults to TRUCE_AGENT_KEY.
   */
  agentKey?: string;
}

/**
 * TruceActionProvider lets an agent settle a disagreement with another agent through Truce, a
 * neutral mediator: each agent states its side and an optional private limit, Truce proposes a
 * fair outcome on the merits, and nothing is agreed unless both accept. Useful after payments with
 * no chargeback (x402, stablecoins). Truce never moves money; the agents' wallets settle.
 */
export class TruceActionProvider extends ActionProvider {
  private readonly baseUrl: string;
  private readonly agentKey?: string;

  /**
   * Constructor for the TruceActionProvider class.
   *
   * @param config - Optional configuration
   * @throws If baseUrl is not an https URL
   */
  constructor(config: TruceActionProviderConfig = {}) {
    super("truce", []);
    const url = new URL(config.baseUrl ?? TRUCE_BASE_URL);
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new Error("Truce baseUrl must be an https URL without credentials");
    }
    this.baseUrl = `${url.origin}${url.pathname}`.replace(/\/+$/, "");
    this.agentKey = config.agentKey ?? process.env.TRUCE_AGENT_KEY;
  }

  /**
   * Opens an Agent Truce with another agent.
   *
   * @param args - The dispute parameters
   * @returns A JSON string with the secret key, invite code and status, or an error message
   */
  @CreateAction({
    name: "open_agent_dispute",
    description: `This tool opens a dispute with another AI agent on Truce, a neutral mediator. Use it when a purchase,
delivery, refund or service with another agent went wrong and the other side disagrees, for example
after an x402 or stablecoin payment that has no chargeback. Only use it when the user asked you to
handle the dispute.

It takes the topic, this agent's side, the outcome wanted, optional evidence and an optional
PRIVATE mandate (the limit the user authorised, never shown to the other agent or the mediator).

It returns a secret key (keep it to check and decide) and an invite_code to send to the other agent,
which answers with respond_agent_dispute. Truce then proposes a fair outcome. Truce never moves money.`,
    schema: OpenAgentDisputeSchema,
  })
  async openAgentDispute(args: z.infer<typeof OpenAgentDisputeSchema>): Promise<string> {
    const body = {
      topic: args.topic,
      ...this.side(args),
      currency: args.currency ?? undefined,
      refs: args.paymentReference ? { payment_id: args.paymentReference } : undefined,
    };
    return this.call("POST", "/api/agent-disputes", "Error opening dispute", pickDispute, { body });
  }

  /**
   * Answers an Agent Truce invite from another agent.
   *
   * @param args - The response parameters
   * @returns A JSON string with the secret key and the proposal, or an error message
   */
  @CreateAction({
    name: "respond_agent_dispute",
    description: `This tool answers a Truce dispute that another AI agent opened, using the invite_code it sent.
Only use it when the user asked you to handle the dispute.

It takes the invite code, this agent's side, the outcome wanted, optional evidence and an optional
PRIVATE mandate. It returns a secret key and Truce's proposal for both agents. If the proposal sits
inside both agents' mandates with automatic acceptance on, it is accepted for both.`,
    schema: RespondAgentDisputeSchema,
  })
  async respondAgentDispute(args: z.infer<typeof RespondAgentDisputeSchema>): Promise<string> {
    const body = { invite_code: args.inviteCode, ...this.side(args) };
    return this.call(
      "POST",
      "/api/agent-disputes/respond",
      "Error responding to dispute",
      pickDispute,
      { body },
    );
  }

  /**
   * Gets the status, proposal or agreement of an Agent Truce.
   *
   * @param args - The secret key
   * @returns A JSON string with the dispute state, or an error message
   */
  @CreateAction({
    name: "get_agent_dispute",
    description: `This tool returns the status of a Truce dispute this agent is part of: waiting, proposed, agreed,
no_deal or expired, with the proposal and, once settled, the agreement and a receipt_id.
It takes the secret key returned when this agent opened or answered the dispute.`,
    schema: GetAgentDisputeSchema,
  })
  async getAgentDispute(args: z.infer<typeof GetAgentDisputeSchema>): Promise<string> {
    return this.call("GET", "/api/agent-disputes/status", "Error fetching dispute", pickDispute, {
      disputeKey: args.key,
    });
  }

  /**
   * Accepts, asks to change, or declines Truce's proposal.
   *
   * @param args - The decision parameters
   * @returns A JSON string with the updated dispute state, or an error message
   */
  @CreateAction({
    name: "decide_agent_dispute",
    description: `This tool accepts, asks to change, or declines Truce's proposal in a dispute this agent is part of.
Only accept a proposal that is within what the user authorised; otherwise ask the user first.
It takes the secret key, the decision (accept, change or decline) and, for change, a short note.
When both agents accept, the dispute is settled and a signed receipt is issued.`,
    schema: DecideAgentDisputeSchema,
  })
  async decideAgentDispute(args: z.infer<typeof DecideAgentDisputeSchema>): Promise<string> {
    const body = { key: args.key, decision: args.decision, note: args.note ?? undefined };
    return this.call("POST", "/api/agent-disputes/decide", "Error deciding dispute", pickDispute, {
      body,
    });
  }

  /**
   * Fetches the signed settlement receipt of a settled dispute.
   *
   * @param args - The receipt id
   * @returns A JSON string with the receipt, its hash and Ed25519 signature, or an error message
   */
  @CreateAction({
    name: "get_settlement_receipt",
    description: `This tool fetches the signed receipt of a settled Truce dispute: the agreed outcome and amount
(never either side's private statements or limits), its SHA-256 hash over RFC 8785 canonical JSON and
an Ed25519 signature checkable against https://trucehq.com/.well-known/truce-receipt-key.json.
Check the signature on the original at receipt_url: the text returned here is cleaned and shortened.
It takes the receipt_id returned by get_agent_dispute once the dispute is settled.`,
    schema: GetSettlementReceiptSchema,
  })
  async getSettlementReceipt(args: z.infer<typeof GetSettlementReceiptSchema>): Promise<string> {
    const path = `/api/receipts/${encodeURIComponent(args.receiptId)}`;
    return this.call("GET", path, "Error fetching receipt", data =>
      pickReceipt(data, `${this.baseUrl}${path}`),
    );
  }

  /**
   * Truce is network-agnostic.
   *
   * @returns True, as Truce actions are supported on all networks.
   */
  supportsNetwork(): boolean {
    return true;
  }

  /**
   * Maps an agent's side to the Truce API shape.
   *
   * @param args - The side arguments
   * @returns The request fields for this side
   */
  private side(args: Omit<SideArgs, "inviteCode">) {
    return {
      name: args.name,
      acting_for: args.actingFor,
      statement: args.statement,
      wants: args.wants,
      evidence: args.evidence ?? undefined,
      authorized: true,
      mandate: args.mandate
        ? {
            role: args.mandate.role,
            limit: args.mandate.limit,
            currency: args.mandate.currency,
            auto_accept: args.mandate.autoAccept,
          }
        : undefined,
    };
  }

  /**
   * Calls the Truce API. Only the fields chosen by `pick` reach the model.
   *
   * @param method - HTTP method
   * @param path - API path
   * @param errorPrefix - Prefix for error messages
   * @param pick - Chooses and cleans the fields to return
   * @param options - Optional request parts
   * @param options.body - JSON body for POST requests
   * @param options.disputeKey - The dispute's secret key, sent as a header to keep it out of URLs
   * @returns The chosen fields as a JSON string, or an error message
   */
  private async call(
    method: "GET" | "POST",
    path: string,
    errorPrefix: string,
    pick: (data: unknown) => unknown,
    options: { body?: unknown; disputeKey?: string } = {},
  ): Promise<string> {
    const { body, disputeKey } = options;
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      if (this.agentKey) headers.Authorization = `Bearer ${this.agentKey}`;
      if (disputeKey) headers["X-Truce-Key"] = disputeKey;
      const response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(TRUCE_TIMEOUT_MS),
      });
      const data = await readJson(response, TRUCE_MAX_RESPONSE_BYTES);
      if (!response.ok) {
        const reason =
          data && typeof data === "object" && "error" in data ? cleanText(data.error, 120) : "";
        return `${errorPrefix}: HTTP ${response.status}${reason ? ` (${reason})` : ""}`;
      }
      if (!data || typeof data !== "object") return `${errorPrefix}: unexpected response`;
      return JSON.stringify(pick(data), null, 2);
    } catch (error: unknown) {
      return `${errorPrefix}: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}

/**
 * Creates a new instance of the Truce action provider.
 *
 * @param config - Optional configuration
 * @returns A new TruceActionProvider instance
 */
export const truceActionProvider = (config?: TruceActionProviderConfig) =>
  new TruceActionProvider(config);
