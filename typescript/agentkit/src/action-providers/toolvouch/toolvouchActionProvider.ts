import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { EvmWalletProvider } from "../../wallet-providers";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { CheckTokenSchema, FindToolsSchema, RouteTaskSchema, ToolVouchConfig } from "./schemas";

const DEFAULT_BASE_URL = "https://toolvouch.tbyuh88.workers.dev";
const DEFAULT_TOKENVOUCH_URL = "https://tokenvouch.tbyuh88.workers.dev";
const USDC_BASE = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const BASE_MAINNET_CAIP2 = "eip155:8453";

/**
 * ToolVouchActionProvider gives agents verified x402 tools:
 * - find_verified_x402_tools (free): best currently-working paid tools for a task
 * - route_x402_task (paid): buy a $0.001 routing plan, then pay the best verified tool directly from
 *   this wallet, with failover (ToolVouch never holds the agent's funds)
 * - check_base_token_safety (paid): buy-then-sell simulation and risk flags for a Base token
 *
 * Paid actions pay with the agent's wallet in USDC on Base via x402, never more than
 * `maxPaymentUsdc` per call.
 */
export class ToolVouchActionProvider extends ActionProvider<EvmWalletProvider> {
  private readonly baseUrl: string;
  private readonly tokenVouchUrl: string;
  private readonly maxPaymentUsdc: number;

  /**
   * Constructor for the ToolVouchActionProvider class.
   *
   * @param config - Optional configuration
   */
  constructor(config: ToolVouchConfig = {}) {
    super("toolvouch", []);
    this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.tokenVouchUrl = (config.tokenVouchUrl ?? DEFAULT_TOKENVOUCH_URL).replace(/\/$/, "");
    this.maxPaymentUsdc =
      config.maxPaymentUsdc ?? parseFloat(process.env.TOOLVOUCH_MAX_PAYMENT_USDC ?? "0.05");
    if (!Number.isFinite(this.maxPaymentUsdc) || this.maxPaymentUsdc < 0) {
      throw new Error(
        `Invalid maxPaymentUsdc "${this.maxPaymentUsdc}": must be a non-negative number`,
      );
    }
  }

  /**
   * Finds the best currently-working paid x402 tools for a task.
   *
   * @param args - The task description and optional price cap
   * @returns A JSON string with ranked tools, or an error message
   */
  @CreateAction({
    name: "find_verified_x402_tools",
    description: `This tool finds paid x402 APIs that are verified to work right now, using ToolVouch's reliability index. It is free.
It takes the following inputs:
- task: what you need done in plain words (e.g. "web search", "weather forecast", "scrape url to markdown")
- maxPriceUsd: the highest price per call you would pay, or null

Important notes:
- Results are ranked by live uptime checks, paid quality checks and real paying-agent demand
- Each result includes its price, endpoint URL and how to call it
- Use route_x402_task to have ToolVouch call the best one for you, with failover`,
    schema: FindToolsSchema,
  })
  async findTools(args: z.infer<typeof FindToolsSchema>): Promise<string> {
    try {
      const url = new URL(`${this.baseUrl}/api/search`);
      url.searchParams.set("task", args.task);
      url.searchParams.set("limit", "5");
      if (args.maxPriceUsd) url.searchParams.set("max_price_usd", String(args.maxPriceUsd));
      const response = await fetch(url.toString());
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const body = (await response.json()) as { results?: unknown[] };
      if (!body.results || body.results.length === 0) {
        return `No verified tools found for "${args.task}". Try simpler words or a higher maxPriceUsd.`;
      }
      return JSON.stringify(body.results, null, 2);
    } catch (error: unknown) {
      return `Error finding tools: ${error}`;
    }
  }

  /**
   * Routes a data task to the best verified x402 tool and returns its answer.
   *
   * @param walletProvider - The wallet provider used to pay
   * @param args - The task and its input
   * @returns A JSON string with the provider, price charged and data, or an error message
   */
  @CreateAction({
    name: "route_x402_task",
    description: `This tool gets data for a lookup task (web search, weather, page-to-markdown, prices, news and more). ToolVouch picks the best verified x402 APIs for the task; this wallet then pays the chosen API directly, the answer is checked, and the next-best API is tried if the answer is empty or broken.
It takes the following inputs:
- task: the kind of tool needed (e.g. "web search")
- query: the actual input (e.g. the search query, city, URL or symbol)

Important notes:
- Costs $0.001 for the routing plan plus the chosen API's own price, paid in USDC on Base from this wallet
- ToolVouch never holds your funds: each API is paid directly
- Refuses to pay an API more than its planned price or to a wallet other than the planned one
- Will not pay more than the configured per-call maximum`,
    schema: RouteTaskSchema,
  })
  async routeTask(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof RouteTaskSchema>,
  ): Promise<string> {
    const url = new URL(`${this.baseUrl}/api/plan`);
    url.searchParams.set("task", args.task);
    url.searchParams.set("q", args.query);
    url.searchParams.set("max_price_usd", String(this.maxPaymentUsdc));
    const planText = await this.paidGet(walletProvider, url.toString(), "Error routing task");
    let steps: PlanStep[];
    try {
      steps = (JSON.parse(planText) as { steps?: PlanStep[] }).steps ?? [];
    } catch {
      return planText; // an error message from paidGet
    }
    if (steps.length === 0) return "Error routing task: no verified tool matches this task";

    const attempts: { resource: string; ok: boolean; note: string }[] = [];
    for (const step of steps) {
      if (step.network !== BASE_MAINNET_CAIP2 || step.price_usd > this.maxPaymentUsdc) {
        attempts.push({
          resource: step.resource,
          ok: false,
          note: "skipped: over the price limit or not on Base",
        });
        continue;
      }
      try {
        const pay = wrapFetchWithPayment(
          fetch,
          this.createClient(walletProvider, { payTo: step.pay_to, maxUsd: step.price_usd }),
        );
        const { url: target, method, headers, body } = step.request;
        const response = await pay(target, { method, headers, body });
        const graded = gradeAnswer(
          response.status,
          response.headers.get("content-type") ?? "",
          await response.text(),
          step.expect_keys ?? [],
        );
        attempts.push({ resource: step.resource, ok: graded.ok, note: graded.note });
        if (graded.ok) {
          return JSON.stringify(
            {
              ok: true,
              provider: {
                resource: step.resource,
                service: step.service,
                price_usd: step.price_usd,
              },
              attempts,
              data: graded.data,
            },
            null,
            2,
          );
        }
      } catch (error: unknown) {
        attempts.push({
          resource: step.resource,
          ok: false,
          note: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return `Error routing task: every planned tool failed. ${JSON.stringify(attempts)}`;
  }

  /**
   * Checks whether a Base token can be bought and sold safely.
   *
   * @param walletProvider - The wallet provider used to pay
   * @param args - The token address
   * @returns A JSON string with the verdict, risk score and flags, or an error message
   */
  @CreateAction({
    name: "check_base_token_safety",
    description: `This tool checks whether a token on Base is safe to buy and can actually be sold, before you trade it. It is a paid TokenVouch check ($0.005 in USDC on Base).
It takes the following inputs:
- tokenAddress: the ERC-20 contract address on Base

Important notes:
- Simulates buying and selling the token on the deepest Uniswap V2/V3 pool (nothing is spent) to catch honeypots and measure hidden buy/sell taxes
- Also flags mint, blacklist, pause and fee-change powers, upgradeable proxies and thin or unlocked liquidity
- Returns a verdict: LIKELY_SAFE, CAUTION, HIGH_RISK, HONEYPOT or NOT_A_TOKEN, plus a 0-100 risk score
- Do not buy a token whose verdict is HONEYPOT or HIGH_RISK
- Not charged if the check cannot complete`,
    schema: CheckTokenSchema,
  })
  async checkToken(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof CheckTokenSchema>,
  ): Promise<string> {
    const url = new URL(`${this.tokenVouchUrl}/api/check`);
    url.searchParams.set("token", args.tokenAddress);
    return this.paidGet(walletProvider, url.toString(), "Error checking token");
  }

  /**
   * Checks if the action provider supports the given network.
   * ToolVouch and TokenVouch settle in USDC on Base mainnet.
   *
   * @param network - The network to check
   * @returns True if the network is Base mainnet
   */
  supportsNetwork = (network: Network) => network.networkId === "base-mainnet";

  /**
   * Performs a GET request that pays via x402 when the server asks for payment.
   *
   * @param walletProvider - The wallet provider used to sign the payment
   * @param url - The URL to request
   * @param errorPrefix - Prefix for error messages
   * @returns The response body as a string, or an error message
   */
  private async paidGet(
    walletProvider: EvmWalletProvider,
    url: string,
    errorPrefix: string,
  ): Promise<string> {
    try {
      const fetchWithPayment = wrapFetchWithPayment(fetch, this.createClient(walletProvider));
      const response = await fetchWithPayment(url);
      const text = await response.text();
      if (!response.ok) {
        return `${errorPrefix}: HTTP ${response.status}. ${text.slice(0, 500)}`;
      }
      return text;
    } catch (error: unknown) {
      return `${errorPrefix}: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  /**
   * Creates an x402 client that signs with the agent's wallet and refuses any payment that is
   * not USDC on Base, exceeds maxPaymentUsdc, or (for a routed call) exceeds the planned price
   * or goes to a wallet other than the planned seller's.
   *
   * @param walletProvider - The wallet provider used to sign payments
   * @param expect - For routed calls: the planned seller wallet and price
   * @param expect.payTo - The seller wallet the plan says to pay (null to skip the check)
   * @param expect.maxUsd - The planned price in USD; larger payment requests are refused
   * @returns A configured x402 client
   */
  private createClient(
    walletProvider: EvmWalletProvider,
    expect?: { payTo: string | null; maxUsd: number },
  ): x402Client {
    const client = new x402Client();
    const account = walletProvider.toSigner();
    const signer = {
      ...account,
      readContract: (args: {
        address: `0x${string}`;
        abi: readonly unknown[];
        functionName: string;
        args?: readonly unknown[];
      }) =>
        walletProvider.readContract({
          address: args.address,
          abi: args.abi as never,
          functionName: args.functionName as never,
          args: args.args as never,
        }),
    };
    registerExactEvmScheme(client, { signer });
    const cap = BigInt(Math.round(this.maxPaymentUsdc * 1e6));
    client.onBeforePaymentCreation(async ({ selectedRequirements: r }) => {
      if (r.network !== BASE_MAINNET_CAIP2 || String(r.asset).toLowerCase() !== USDC_BASE) {
        return { abort: true, reason: "toolvouch: only USDC on Base is allowed" };
      }
      if (expect && BigInt(r.amount) > BigInt(Math.round(expect.maxUsd * 1e6))) {
        return { abort: true, reason: "toolvouch: the API asked more than its planned price" };
      }
      if (expect?.payTo && String(r.payTo).toLowerCase() !== expect.payTo.toLowerCase()) {
        return {
          abort: true,
          reason: "toolvouch: the API asked to be paid to a different wallet than planned",
        };
      }
      if (BigInt(r.amount) > cap) {
        return {
          abort: true,
          reason: `toolvouch: payment of ${Number(r.amount) / 1e6} USDC exceeds maxPaymentUsdc ${this.maxPaymentUsdc}`,
        };
      }
      return undefined;
    });
    return client;
  }
}

interface PlanStep {
  resource: string;
  service: string;
  price_usd: number;
  network: string;
  pay_to: string | null;
  request: { url: string; method: "GET" | "POST"; headers: Record<string, string>; body?: string };
  expect_keys?: string[];
}

/**
 * Grades a paid answer: a 2xx with real data, shaped like the API's own description.
 *
 * @param status - HTTP status
 * @param contentType - Response content type
 * @param text - Response body
 * @param expectKeys - Keys the API says its JSON answer contains
 * @returns Whether the answer is usable, a short note, and the parsed data
 */
function gradeAnswer(
  status: number,
  contentType: string,
  text: string,
  expectKeys: string[],
): { ok: boolean; note: string; data?: unknown } {
  if (status < 200 || status >= 300) return { ok: false, note: `http-${status}` };
  if (!text.trim()) return { ok: false, note: "empty-body" };
  if (!contentType.includes("json")) {
    return text.trim().length >= 40
      ? { ok: true, note: "ok-text", data: text }
      : { ok: false, note: "too-short" };
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, note: "invalid-json" };
  }
  if (body == null || (typeof body === "object" && Object.keys(body as object).length === 0)) {
    return { ok: false, note: "no-data" };
  }
  if (typeof body === "object" && !Array.isArray(body)) {
    const o = body as Record<string, unknown>;
    if (o.error && Object.keys(o).length <= 3) return { ok: false, note: "error-payload" };
    if (expectKeys.length && expectKeys.filter(k => k in o).length / expectKeys.length < 0.3) {
      return { ok: false, note: "schema-mismatch" };
    }
  }
  return { ok: true, note: "ok", data: body };
}

export const toolvouchActionProvider = (config?: ToolVouchConfig) =>
  new ToolVouchActionProvider(config);
