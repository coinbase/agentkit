import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { EvmWalletProvider } from "../../wallet-providers";
import { ATTESTA_API_URL, ATTESTA_REGISTRY } from "./constants";
import { GetVerdictSchema, ListVerdictsSchema, QuoteSchema, RentSchema } from "./schemas";

/**
 * Configuration for the Attesta action provider.
 */
export interface AttestaActionProviderConfig {
  /** Attesta API base URL. Defaults to https://api.attestagpu.xyz. */
  apiUrl?: string;
  /** An existing Attesta API key (atk_...). Without one, `attesta_rent` signs in with the agent's wallet. */
  apiKey?: string;
}

/**
 * AttestaActionProvider reads onchain verdicts for GPU rentals from Attesta's verifier
 * (AttestaRegistry on Robinhood Chain) and quotes and rents verified H100/H200 time paid in USDG.
 */
export class AttestaActionProvider extends ActionProvider<EvmWalletProvider> {
  private readonly apiUrl: string;
  private apiKey?: string;

  /**
   * Constructor for the AttestaActionProvider class.
   *
   * @param config - Optional API URL and API key.
   */
  constructor(config: AttestaActionProviderConfig = {}) {
    super("attesta", []);
    this.apiUrl = (config.apiUrl ?? ATTESTA_API_URL).replace(/\/+$/, "");
    this.apiKey = config.apiKey;
  }

  /**
   * Gets the verdict for one rental.
   *
   * @param args - The job id or job key.
   * @returns A JSON string with the verdict, or an error message.
   */
  @CreateAction({
    name: "attesta_get_verdict",
    description: `This tool reads the onchain verdict for one Attesta GPU rental from AttestaRegistry (${ATTESTA_REGISTRY}, Robinhood Chain).
It takes the following inputs:
- id: the Attesta job id (job_...) or the 32-byte job key (0x...)

Important notes:
- status is open or closed while the provider's and buyer's usage reports are being committed and revealed; only finalized jobs have a result
- result.verdict is Match, Mismatch or Insufficient Evidence, with the deciding field, per-field results and the finalizing transaction
- Insufficient Evidence is not a provider failure: not enough independent reports were revealed
- A not_found error means the job is not registered on the verifier
- No API key or wallet is needed`,
    schema: GetVerdictSchema,
  })
  async getVerdict(args: z.infer<typeof GetVerdictSchema>): Promise<string> {
    try {
      const v = await this.request("GET", `/v1/verdicts/${encodeURIComponent(args.id)}`);
      return JSON.stringify(v, null, 2);
    } catch (error: unknown) {
      return `Error getting Attesta verdict: ${error instanceof Error ? error.message : error}`;
    }
  }

  /**
   * Lists recent finalized verdicts.
   *
   * @param args - Optional GPU, provider and limit filters.
   * @returns A JSON string with the verdicts, or an error message.
   */
  @CreateAction({
    name: "attesta_list_verdicts",
    description: `This tool lists recent finalized verdicts from Attesta's onchain verifier, newest first.
It takes the following inputs:
- gpu: optional GPU model (H100, H200)
- provider: optional provider node agent address (0x...)
- limit: optional, 1-100 (default 20)

Important notes:
- Use it to check a provider's track record: count Match, Mismatch and Insufficient Evidence
- An empty list means no finalized rental matches the filter yet
- No API key or wallet is needed`,
    schema: ListVerdictsSchema,
  })
  async listVerdicts(args: z.infer<typeof ListVerdictsSchema>): Promise<string> {
    try {
      const q = new URLSearchParams();
      q.set("limit", String(args.limit ?? 20));
      if (args.gpu) q.set("gpu", args.gpu);
      if (args.provider) q.set("provider", args.provider);
      const v = await this.request("GET", `/v1/verdicts?${q}`);
      return JSON.stringify(v, null, 2);
    } catch (error: unknown) {
      return `Error listing Attesta verdicts: ${error instanceof Error ? error.message : error}`;
    }
  }

  /**
   * Gets a quote for GPU time.
   *
   * @param args - GPU model, count, hours and trust class.
   * @returns A JSON string with the quote, or an error message.
   */
  @CreateAction({
    name: "attesta_quote",
    description: `This tool gets a 60-second quote for verified GPU time on Attesta, priced in USDG.
It takes the following inputs:
- sku: GPU model, e.g. H100 or H200
- gpus: number of GPUs, 1-8
- hours: rental length in hours
- trustClass: optional, aggregated (default), bonded_attested or confidential

Important notes:
- Returns quote_id (qt_...), the total and the most USDG at risk at a time; pass quote_id to attesta_rent
- inventory_unavailable means no matching offer right now; try later or another GPU
- No API key or wallet is needed`,
    schema: QuoteSchema,
  })
  async quote(args: z.infer<typeof QuoteSchema>): Promise<string> {
    try {
      const q = await this.request("POST", "/v1/quotes", {
        sku: args.sku,
        gpus: args.gpus,
        hours: args.hours,
        trust_class: args.trustClass ?? "aggregated",
      });
      return JSON.stringify(q, null, 2);
    } catch (error: unknown) {
      return `Error getting Attesta quote: ${error instanceof Error ? error.message : error}`;
    }
  }

  /**
   * Rents GPU time from a quote in two steps: a spend preview, then the launch.
   *
   * @param walletProvider - The wallet that signs in to Attesta as the buyer.
   * @param args - Quote id, preview id and confirmation.
   * @returns A JSON string with the preview or the launched job, or an error message.
   */
  @CreateAction({
    name: "attesta_rent",
    description: `This tool rents GPU time on Attesta from a quote, in two calls.
It takes the following inputs:
- quoteId: the quote id (qt_...) from attesta_quote
- previewId: null on the first call; the pv_... id from the first call on the second
- confirm: false on the first call; true on the second

Important notes:
- First call: returns a spend preview (total, most USDG at risk at a time). Show it to the user and get their approval before the second call
- Second call: launches the job and returns its id and the unsigned payment transactions (a USDG approval and a payment stream) in next_actions
- The tool never sends a transaction or moves funds; it signs only Attesta's sign-in message with the wallet to get an API key
- The wallet becomes the buyer of record`,
    schema: RentSchema,
  })
  async rent(walletProvider: EvmWalletProvider, args: z.infer<typeof RentSchema>): Promise<string> {
    try {
      await this.ensureApiKey(walletProvider);
      if (!args.confirm || !args.previewId) {
        const preview = await this.request("POST", "/v1/spend/preview", {
          action: "launch",
          quote_id: args.quoteId,
        });
        return JSON.stringify(
          {
            ...preview,
            next: `To launch, call attesta_rent again with previewId ${preview.preview_id} and confirm true after the user approves.`,
          },
          null,
          2,
        );
      }
      const job = await this.request("POST", "/v1/jobs", {
        preview_id: args.previewId,
        quote_id: args.quoteId,
      });
      return JSON.stringify(job, null, 2);
    } catch (error: unknown) {
      return `Error renting on Attesta: ${error instanceof Error ? error.message : error}`;
    }
  }

  /**
   * Attesta's REST endpoints are chain-agnostic; renting signs a plain message.
   *
   * @returns True on every network.
   */
  supportsNetwork(): boolean {
    return true;
  }

  /**
   * Signs in with the wallet once and keeps the API key for this provider instance.
   *
   * @param walletProvider - The wallet that signs Attesta's sign-in message.
   */
  private async ensureApiKey(walletProvider: EvmWalletProvider): Promise<void> {
    if (this.apiKey) return;
    const ch = await this.request("POST", "/v1/auth/challenge", {
      wallet: walletProvider.getAddress(),
    });
    const signature = await walletProvider.signMessage(ch.message);
    const login = await this.request("POST", "/v1/auth/login", {
      nonce: ch.nonce,
      signature,
      label: "agentkit",
    });
    this.apiKey = login.api_key;
  }

  /**
   * Calls the Attesta API and returns the parsed JSON body.
   *
   * @param method - HTTP method.
   * @param path - Path and query.
   * @param body - Optional JSON body for POST.
   * @returns The parsed response.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async request(method: "GET" | "POST", path: string, body?: unknown): Promise<any> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    if (method === "POST") {
      headers["content-type"] = "application/json";
      headers["idempotency-key"] =
        `agentkit-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }
    const res = await fetch(`${this.apiUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = data?.error;
      throw new Error(e?.code ? `${e.code}: ${e.message}` : `HTTP ${res.status}`);
    }
    return data;
  }
}

/**
 * Creates a new instance of the Attesta action provider.
 *
 * @param config - Optional API URL and API key.
 * @returns A new AttestaActionProvider instance.
 */
export const attestaActionProvider = (config?: AttestaActionProviderConfig) =>
  new AttestaActionProvider(config);
