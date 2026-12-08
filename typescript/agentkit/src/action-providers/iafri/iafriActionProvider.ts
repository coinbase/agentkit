import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { Network } from "../../network";
import { CreateAction } from "../actionDecorator";
import { EvmWalletProvider, SvmWalletProvider, WalletProvider } from "../../wallet-providers";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { registerExactSvmScheme } from "@x402/svm/exact/client";
import {
  buildUrlWithParams,
  createNoRedirectFetch,
  getX402Networks,
  handleHttpError,
} from "../x402/utils";
import {
  BaseSwapQuoteSchema,
  IafriConfig,
  OfacScreenSchema,
  PerpFundingArbSchema,
  TxGuardSchema,
} from "./schemas";

const DEFAULT_IAFRI_BASE_URL = "https://x402.iafri.com";
const DEFAULT_MAX_PAYMENT_USDC = 0.05;
const IAFRI_SUPPORTED_NETWORKS = ["base-mainnet", "solana-mainnet"] as const;

/**
 * IafriActionProvider wraps flagship x402-paid DeFi, compliance, and market intelligence
 * endpoints from iAfri (https://x402.iafri.com) using AgentKit's built-in x402 client.
 */
export class IafriActionProvider extends ActionProvider<WalletProvider> {
  private readonly baseUrl: string;
  private readonly maxPaymentUsdc: number;

  /**
   * Creates a new instance of IafriActionProvider.
   *
   * @param config - Optional configuration for the iAfri API base URL and USDC spend cap
   */
  constructor(config: IafriConfig = {}) {
    super("iafri", []);
    this.baseUrl = (config.baseUrl ?? DEFAULT_IAFRI_BASE_URL).replace(/\/$/, "");
    this.maxPaymentUsdc =
      config.maxPaymentUsdc ??
      parseFloat(process.env.IAFRI_MAX_PAYMENT_USDC ?? String(DEFAULT_MAX_PAYMENT_USDC));
  }

  /**
   * Screens an EVM transaction target before execution for sanctions, contract risk, and security flags.
   *
   * @param walletProvider - The EVM or SVM wallet provider used to sign the x402 USDC micropayment ($0.002)
   * @param args - Transaction parameters to evaluate
   * @returns JSON string containing the Tx Guard verdict and risk signals
   */
  @CreateAction({
    name: "iafri_tx_guard",
    description:
      "Pre-transaction security gate via iAfri x402 ($0.002 USDC). Evaluates a recipient EVM address, optional sender, token, USD amount, and chain (base, ethereum, arbitrum, optimism, polygon) before signing a transaction.",
    schema: TxGuardSchema,
  })
  async txGuard(
    walletProvider: WalletProvider,
    args: z.infer<typeof TxGuardSchema>,
  ): Promise<string> {
    const queryParams: Record<string, string> = { to: args.to };
    if (args.from) {
      queryParams.from = args.from;
    }
    if (args.token) {
      queryParams.token = args.token;
    }
    if (args.amount_usd !== null && args.amount_usd !== undefined) {
      queryParams.amount_usd = String(args.amount_usd);
    }
    if (args.chain) {
      queryParams.chain = args.chain;
    }
    return this.callEndpoint(walletProvider, "/x402/tx-guard", queryParams);
  }

  /**
   * Screens a crypto wallet address and/or entity name against the live US Treasury OFAC SDN list.
   *
   * @param walletProvider - The EVM or SVM wallet provider used to sign the x402 USDC micropayment ($0.001)
   * @param args - Wallet address and/or entity name to screen
   * @returns JSON string containing the deterministic allow/warn/block verdict and matches
   */
  @CreateAction({
    name: "iafri_ofac_screen",
    description:
      "Live US Treasury OFAC SDN sanctions screening via iAfri x402 ($0.001 USDC). Screens a crypto wallet address (EVM, BTC, TRX, SOL) and/or entity/individual name and returns a deterministic allow/warn/block verdict with matched UID and programs.",
    schema: OfacScreenSchema,
  })
  async ofacScreen(
    walletProvider: WalletProvider,
    args: z.infer<typeof OfacScreenSchema>,
  ): Promise<string> {
    if (!args.address && !args.name) {
      return JSON.stringify(
        {
          error: true,
          message: "Missing required parameter",
          details: "Provide at least one of 'address' or 'name' to screen against OFAC SDN.",
        },
        null,
        2,
      );
    }

    const queryParams: Record<string, string> = {};
    if (args.address) {
      queryParams.address = args.address;
    }
    if (args.name) {
      queryParams.name = args.name;
    }
    return this.callEndpoint(walletProvider, "/x402/ofac-screen", queryParams);
  }

  /**
   * Fetches a live Base mainnet DEX swap quote via KyberSwap Aggregator (with Velora fallback).
   *
   * @param walletProvider - The EVM or SVM wallet provider used to sign the x402 USDC micropayment ($0.001)
   * @param args - Swap token pair and input amount in atomic units
   * @returns JSON string containing the live Base swap quote and route details
   */
  @CreateAction({
    name: "iafri_base_swap_quote",
    description:
      "Live Base mainnet DEX swap quote via iAfri x402 ($0.001 USDC) powered by KyberSwap Aggregator with Velora fallback. Supports token aliases (WETH, USDC, ETH, CBBTC, AERO, VIRTUAL, DEGEN) or raw Base 0x ERC-20 addresses.",
    schema: BaseSwapQuoteSchema,
  })
  async baseSwapQuote(
    walletProvider: WalletProvider,
    args: z.infer<typeof BaseSwapQuoteSchema>,
  ): Promise<string> {
    const queryParams: Record<string, string> = {};
    if (args.token_in) {
      queryParams.token_in = args.token_in;
    }
    if (args.token_out) {
      queryParams.token_out = args.token_out;
    }
    if (args.amount_in) {
      queryParams.amount_in = args.amount_in;
    }
    return this.callEndpoint(walletProvider, "/x402/base-swap-quote", queryParams);
  }

  /**
   * Scans cross-venue perpetual futures funding rate arbitrage across Hyperliquid, Binance, Bybit, and dYdX.
   *
   * @param walletProvider - The EVM or SVM wallet provider used to sign the x402 USDC micropayment ($0.002)
   * @param args - Optional coin filter, result limit, and minimum APR spread threshold
   * @returns JSON string containing ranked funding arbitrage opportunities and crowding risk scores
   */
  @CreateAction({
    name: "iafri_perp_funding_arb",
    description:
      "Cross-venue perpetual futures funding rate arbitrage scanner via iAfri x402 ($0.002 USDC) comparing Hyperliquid, Binance, Bybit, and dYdX with net APR spread, mark/oracle premium, and crowding risk scores.",
    schema: PerpFundingArbSchema,
  })
  async perpFundingArb(
    walletProvider: WalletProvider,
    args: z.infer<typeof PerpFundingArbSchema>,
  ): Promise<string> {
    const queryParams: Record<string, string> = {};
    if (args.coin) {
      queryParams.coin = args.coin;
    }
    if (args.limit !== null && args.limit !== undefined) {
      queryParams.limit = String(args.limit);
    }
    if (args.min_apr_spread !== null && args.min_apr_spread !== undefined) {
      queryParams.min_apr_spread = String(args.min_apr_spread);
    }
    return this.callEndpoint(walletProvider, "/x402/perp-funding-arb", queryParams);
  }

  /**
   * Checks whether the provider supports the given network.
   *
   * @param network - The network to check support for
   * @returns True if the network is supported for iAfri x402 USDC settlement
   */
  supportsNetwork = (network: Network): boolean =>
    (IAFRI_SUPPORTED_NETWORKS as readonly string[]).includes(network.networkId!);

  /**
   * Calls an iAfri x402 endpoint with automatic USDC payment handling and spend controls.
   *
   * @param walletProvider - The wallet provider used to sign x402 payments
   * @param path - Endpoint path on the iAfri server
   * @param queryParams - Query parameters for the GET request
   * @returns JSON string with the parsed response or error details
   */
  private async callEndpoint(
    walletProvider: WalletProvider,
    path: string,
    queryParams: Record<string, string>,
  ): Promise<string> {
    const endpointUrl = `${this.baseUrl}${path}`;
    const finalUrl = buildUrlWithParams(
      endpointUrl,
      Object.keys(queryParams).length > 0 ? queryParams : null,
    );

    try {
      if (
        !(
          walletProvider instanceof EvmWalletProvider || walletProvider instanceof SvmWalletProvider
        )
      ) {
        return JSON.stringify(
          {
            error: true,
            message: "Unsupported wallet provider",
            details: "Only EvmWalletProvider and SvmWalletProvider are supported",
          },
          null,
          2,
        );
      }

      const client = await this.createX402Client(walletProvider);
      const fetchWithPayment = wrapFetchWithPayment(createNoRedirectFetch(), client);
      const response = await fetchWithPayment(finalUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
      });

      const data = await this.parseResponseData(response);
      const paymentProof = this.parsePaymentProof(response);

      if (response.status !== 200) {
        return JSON.stringify(
          {
            success: false,
            message: `Request failed with status ${response.status}. Payment was not settled.`,
            url: finalUrl,
            status: response.status,
            data,
          },
          null,
          2,
        );
      }

      return JSON.stringify(
        {
          success: true,
          url: finalUrl,
          status: response.status,
          data,
          paymentProof,
        },
        null,
        2,
      );
    } catch (error) {
      return handleHttpError(error, finalUrl);
    }
  }

  /**
   * Creates an x402 client configured for the given wallet provider with USDC spend controls.
   *
   * @param walletProvider - The wallet provider to configure the client for
   * @returns Configured x402Client instance
   */
  private async createX402Client(walletProvider: WalletProvider): Promise<x402Client> {
    if (!Number.isFinite(this.maxPaymentUsdc) || this.maxPaymentUsdc < 0) {
      throw new Error(
        `Invalid maxPaymentUsdc "${this.maxPaymentUsdc}": must be a non-negative finite number`,
      );
    }

    const client = new x402Client();
    client.setSpendControls({ maxAmountPerPayment: this.maxPaymentUsdc });

    const walletNetworks = getX402Networks(walletProvider.getNetwork());
    client.registerPolicy((_x402Version, paymentRequirements) =>
      paymentRequirements.filter(paymentRequirement =>
        walletNetworks.includes(paymentRequirement.network),
      ),
    );

    if (walletProvider instanceof EvmWalletProvider) {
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
    } else if (walletProvider instanceof SvmWalletProvider) {
      const signer = await walletProvider.toSigner();
      registerExactSvmScheme(client, { signer });
    }

    return client;
  }

  /**
   * Parses response payload as JSON when available, otherwise as plain text.
   *
   * @param response - The fetch Response object
   * @returns Parsed response body
   */
  private async parseResponseData(response: Response): Promise<unknown> {
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      return response.json();
    }
    return response.text();
  }

  /**
   * Extracts and decodes the x402 payment receipt header if present.
   *
   * @param response - The fetch Response object
   * @returns Decoded payment proof object or null
   */
  private parsePaymentProof(response: Response): Record<string, unknown> | null {
    const paymentResponseHeader =
      response.headers.get("payment-response") ?? response.headers.get("x-payment-response");
    if (!paymentResponseHeader) {
      return null;
    }

    try {
      return JSON.parse(atob(paymentResponseHeader));
    } catch {
      return { raw: paymentResponseHeader };
    }
  }
}

export const iafriActionProvider = (config?: IafriConfig) => new IafriActionProvider(config);
