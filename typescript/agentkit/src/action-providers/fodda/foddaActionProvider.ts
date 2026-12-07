import { z } from "zod";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { EvmWalletProvider } from "../../wallet-providers";
import {
  FoddaActionProviderConfig,
  FoddaConsultExpertSchema,
  FoddaListGraphsSchema,
  FoddaSearchSchema,
} from "./schemas";
import {
  DEFAULT_MAX_PAYMENT_USDC,
  FODDA_API_URL,
  FODDA_SUPPORTED_X402_NETWORKS,
} from "./constants";

/**
 * FoddaActionProvider provides actions for discovering and querying expert-curated
 * market intelligence, trend graphs, and Human Agents on the Fodda Context Layer.
 *
 * Paid endpoints are resolved autonomously using the standard x402 protocol (v1/v2, EIP-3009)
 * on Base Mainnet with enforced USDC spend caps, or via an optional Fodda API key.
 */
export class FoddaActionProvider extends ActionProvider<EvmWalletProvider> {
  private readonly apiKey?: string;
  private readonly maxPaymentUsdc: number;

  /**
   * Constructs a new FoddaActionProvider.
   *
   * @param config - Optional configuration for API key and x402 USDC spend cap
   */
  constructor(config: FoddaActionProviderConfig = {}) {
    super("fodda", []);
    this.apiKey = config.apiKey ?? process.env.FODDA_API_KEY;
    this.maxPaymentUsdc = config.maxPaymentUsdc ?? DEFAULT_MAX_PAYMENT_USDC;

    if (!Number.isFinite(this.maxPaymentUsdc) || this.maxPaymentUsdc < 0) {
      throw new Error(
        `Invalid maxPaymentUsdc "${this.maxPaymentUsdc}": must be a non-negative finite number`,
      );
    }
  }

  /**
   * Lists available Fodda knowledge graphs (free, unauthenticated catalog endpoint).
   *
   * @param _walletProvider - The EVM wallet provider (unused for free catalog endpoint)
   * @param args - Optional keyword filter
   * @returns JSON string of matching Fodda graphs
   */
  @CreateAction({
    name: "list_fodda_graphs",
    description: `Lists available curated knowledge graphs on Fodda (free, no payment required).
Use this first if you need to discover valid graph slugs before calling search_fodda.`,
    schema: FoddaListGraphsSchema,
  })
  async listFoddaGraphs(
    _walletProvider: EvmWalletProvider,
    args: z.infer<typeof FoddaListGraphsSchema>,
  ): Promise<string> {
    const url = new URL(`${FODDA_API_URL}/v1/graphs`);
    if (args.query) {
      url.searchParams.set("q", args.query);
    }

    const response = await fetch(url.toString(), { method: "GET" });
    if (!response.ok) {
      throw new Error(
        `Fodda catalog request failed with status ${response.status}: ${await response.text()}`,
      );
    }

    return await response.text();
  }

  /**
   * Searches Fodda domain knowledge graphs, industry reports, or a specific graph.
   *
   * @param walletProvider - The EVM wallet provider used to sign x402 payments on Base Mainnet
   * @param args - Search query, optional scope/graphSlug, and result limit
   * @returns Search results as JSON string
   */
  @CreateAction({
    name: "search_fodda",
    description: `Searches curated market intelligence, consumer trends, and industry research reports on Fodda.
Autonomously resolves x402 USDC micropayments on Base Mainnet within the configured spend cap (or uses FODDA_API_KEY if configured).

Inputs:
- query: The research question or topic to search for.
- scope: 'domain' (default) or 'report' when searching across all graphs.
- graphSlug: Optional specific graph slug (e.g. 'retail') to search within.
- limit: Maximum results to return (1-10, default 5).`,
    schema: FoddaSearchSchema,
  })
  async searchFodda(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof FoddaSearchSchema>,
  ): Promise<string> {
    const path = args.graphSlug
      ? `/v1/graphs/${encodeURIComponent(args.graphSlug)}/search`
      : `/v1/search/${args.scope}`;

    const url = new URL(`${FODDA_API_URL}${path}`);
    url.searchParams.set("q", args.query);
    url.searchParams.set("limit", String(args.limit));

    return await this.executePaidRequest(walletProvider, url.toString(), { method: "GET" });
  }

  /**
   * Consults a Fodda Human Agent (expert persona grounded in their research graph).
   *
   * @param walletProvider - The EVM wallet provider used to sign x402 payments on Base Mainnet
   * @param args - Expert slug and question message
   * @returns Expert response as JSON string
   */
  @CreateAction({
    name: "consult_fodda_expert",
    description: `Consults a Fodda Human Agent grounded in their curated research graph.
Autonomously resolves x402 USDC micropayments on Base Mainnet within the configured spend cap (or uses FODDA_API_KEY if configured).`,
    schema: FoddaConsultExpertSchema,
  })
  async consultFoddaExpert(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof FoddaConsultExpertSchema>,
  ): Promise<string> {
    const url = `${FODDA_API_URL}/v1/human-agents/consult`;

    return await this.executePaidRequest(walletProvider, url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        expert_slug: args.expertSlug,
        message: args.message,
      }),
    });
  }

  /**
   * Checks if the Fodda action provider supports the given network.
   * Fodda x402 settlement runs on Base Mainnet (Chain ID 8453).
   *
   * @param network - The network to check
   * @returns True if network is Base Mainnet, false otherwise
   */
  supportsNetwork = (network: Network) =>
    network.networkId === "base-mainnet" || network.chainId === "8453";

  /**
   * Executes a request to Fodda using either the configured API key or standard x402 payment.
   *
   * @param walletProvider - The EVM wallet provider for x402 signing
   * @param url - Target Fodda API URL
   * @param init - Fetch request init options
   * @returns Response body text
   */
  private async executePaidRequest(
    walletProvider: EvmWalletProvider,
    url: string,
    init: RequestInit,
  ): Promise<string> {
    if (this.apiKey) {
      const headers = new Headers(init.headers);
      headers.set("X-API-Key", this.apiKey);
      const response = await fetch(url, { ...init, headers, redirect: "error" });
      if (!response.ok) {
        throw new Error(`Fodda API request failed (${response.status}): ${await response.text()}`);
      }
      return await response.text();
    }

    const client = this.createX402Client(walletProvider);
    const fetchWithPayment = wrapFetchWithPayment(fetch, client);
    const response = await fetchWithPayment(url, { ...init, redirect: "error" });

    if (!response.ok) {
      throw new Error(`Fodda x402 request failed (${response.status}): ${await response.text()}`);
    }

    return await response.text();
  }

  /**
   * Creates an x402 client bound to the EVM wallet provider with strict Base Mainnet
   * network filtering and USDC spend controls.
   *
   * @param walletProvider - The EVM wallet provider
   * @returns Configured x402Client
   */
  private createX402Client(walletProvider: EvmWalletProvider): x402Client {
    const client = new x402Client();
    client.setSpendControls({ maxAmountPerPayment: this.maxPaymentUsdc });
    client.registerPolicy((_x402Version, paymentRequirements) =>
      paymentRequirements.filter(req =>
        (FODDA_SUPPORTED_X402_NETWORKS as readonly string[]).includes(req.network),
      ),
    );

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

    return client;
  }
}

export const foddaActionProvider = (config?: FoddaActionProviderConfig) =>
  new FoddaActionProvider(config);
