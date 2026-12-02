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
 * - route_x402_task (paid): run a data task through the best verified tool, with failover
 * - check_base_token_safety (paid): buy-then-sell simulation and risk flags for a Base token
 *
 * Paid actions pay with the agent's wallet in USDC on Base via x402, never more than
 * `maxPaymentUsdc` per call, and are only charged when the call succeeds.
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
    description: `This tool gets data for a lookup task in one paid call (web search, weather, page-to-markdown, prices, news and more). ToolVouch picks the best verified x402 API, pays it, checks the answer, and automatically retries the next-best API if the answer is empty or broken.
It takes the following inputs:
- task: the kind of tool needed (e.g. "web search")
- query: the actual input (e.g. the search query, city, URL or symbol)

Important notes:
- Costs the chosen provider's price + 30%, paid in USDC on Base from this wallet
- Only charged when a good answer comes back
- Will not pay more than the configured per-call maximum`,
    schema: RouteTaskSchema,
  })
  async routeTask(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof RouteTaskSchema>,
  ): Promise<string> {
    const url = new URL(`${this.baseUrl}/api/route`);
    url.searchParams.set("task", args.task);
    url.searchParams.set("q", args.query);
    url.searchParams.set("max_price_usd", String(this.maxPaymentUsdc));
    return this.paidGet(walletProvider, url.toString(), "Error routing task");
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
        return `${errorPrefix}: HTTP ${response.status} (not charged). ${text.slice(0, 500)}`;
      }
      return text;
    } catch (error: unknown) {
      return `${errorPrefix}: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  /**
   * Creates an x402 client that signs with the agent's wallet and refuses any payment that is
   * not USDC on Base or that exceeds maxPaymentUsdc.
   *
   * @param walletProvider - The wallet provider used to sign payments
   * @returns A configured x402 client
   */
  private createClient(walletProvider: EvmWalletProvider): x402Client {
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

export const toolvouchActionProvider = (config?: ToolVouchConfig) =>
  new ToolVouchActionProvider(config);
