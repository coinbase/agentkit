import { z } from "zod";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { EvmWalletProvider } from "../../wallet-providers";
import { Network } from "../../network";
import { GetTokenVerdictSchema, VetTokenSchema } from "./schemas";

/** Default API: a pay-per-call token safety service on Base (x402, USDC). */
export const DEFAULT_TOKEN_VERDICT_API_URL = "https://x402-seller-m8nx.onrender.com";

const EVM_ADDRESS = /^0x[a-fA-F0-9]{40}$/;
const SOLANA_MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Configuration for the TokenVerdictActionProvider.
 */
export interface TokenVerdictConfig {
  /** Base URL of the token verdict API. Defaults to DEFAULT_TOKEN_VERDICT_API_URL. */
  apiUrl?: string;
  /** Maximum USDC the agent may pay for a single call. Defaults to 0.05. */
  maxPaymentUsdc?: number;
}

/**
 * Extract a human-readable message from an unknown error.
 *
 * @param error - The error to extract a message from.
 * @returns A human-readable error message string.
 */
function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.toString();
  return String(error);
}

/**
 * TokenVerdictActionProvider lets an agent check a token for rug-pull and honeypot risk
 * before it trades. Each call is paid per request over x402 (USDC on Base) from the agent's
 * own wallet: no API key and no account.
 *
 * - get_token_verdict: a letter grade (A to F), one sentence, the top reasons, whether the
 *   token can be sold, its sell tax, and a 6h rug probability for fresh launches.
 * - vet_token: the full evidence behind that verdict (live buy/sell simulation, contract
 *   checks, liquidity-drain trend, wash-trading check, market data).
 */
export class TokenVerdictActionProvider extends ActionProvider<EvmWalletProvider> {
  private readonly apiUrl: string;
  private readonly maxPaymentUsdc: number;

  /**
   * Creates a new TokenVerdictActionProvider.
   *
   * @param config - Optional configuration.
   */
  constructor(config: TokenVerdictConfig = {}) {
    super("token_verdict", []);
    this.apiUrl = (config.apiUrl ?? DEFAULT_TOKEN_VERDICT_API_URL).replace(/\/+$/, "");
    this.maxPaymentUsdc = config.maxPaymentUsdc ?? 0.05;
  }

  /**
   * Get a graded verdict for a token.
   *
   * @param walletProvider - The wallet that pays for the call.
   * @param args - The token address and chain.
   * @returns JSON string with the verdict, or an error message.
   */
  @CreateAction({
    name: "get_token_verdict",
    description: `Check a token for rug-pull and honeypot risk BEFORE buying or swapping into it.
Returns a letter grade (A = no flags, B = soft flag or partial data, C = caution on an established token,
D = caution on a fresh launch, F = avoid), a one-line explanation, the top reasons, whether the token
can actually be sold (live sell simulation), its sell tax, and for fresh launches the probability it
rugs within 6 hours. Paid per call in USDC on Base via x402 (about $0.01) from this wallet.

Inputs:
- tokenAddress: token contract address (0x…) or Solana mint
- chain: base (default), eth, bsc, polygon, arbitrum, optimism or solana

Treat grade F as do-not-trade. Not financial advice.`,
    schema: GetTokenVerdictSchema,
  })
  async getTokenVerdict(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof GetTokenVerdictSchema>,
  ): Promise<string> {
    return this.paidGet(walletProvider, "/verdict", args.tokenAddress, args.chain);
  }

  /**
   * Get the full safety report for a token.
   *
   * @param walletProvider - The wallet that pays for the call.
   * @param args - The token address and chain.
   * @returns JSON string with the report, or an error message.
   */
  @CreateAction({
    name: "vet_token",
    description: `Full token safety report: clear / caution / avoid with every reason, live buy/sell simulation,
contract checks (mint, proxy, owner powers, LP lock), liquidity-drain trend, wash-trading check and market
data. Use when get_token_verdict is not enough detail. Paid per call in USDC on Base via x402 (about $0.02).

Inputs:
- tokenAddress: token contract address (0x…) or Solana mint
- chain: base (default), eth, bsc, polygon, arbitrum, optimism or solana`,
    schema: VetTokenSchema,
  })
  async vetToken(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof VetTokenSchema>,
  ): Promise<string> {
    return this.paidGet(walletProvider, "/vet", args.tokenAddress, args.chain);
  }

  /**
   * Payments settle in USDC on Base mainnet.
   *
   * @param network - The network to check.
   * @returns True for Base mainnet.
   */
  supportsNetwork(network: Network): boolean {
    return network.protocolFamily === "evm" && network.networkId === "base-mainnet";
  }

  /**
   * Call a paid endpoint, paying the x402 challenge from the wallet.
   *
   * @param walletProvider - The paying wallet.
   * @param path - Endpoint path.
   * @param tokenAddress - Token to check.
   * @param chain - Chain the token lives on.
   * @returns JSON string result or an error message.
   */
  private async paidGet(
    walletProvider: EvmWalletProvider,
    path: "/verdict" | "/vet",
    tokenAddress: string,
    chain: string,
  ): Promise<string> {
    const valid =
      chain === "solana" ? SOLANA_MINT.test(tokenAddress) : EVM_ADDRESS.test(tokenAddress);
    if (!valid) {
      return `Error: "${tokenAddress}" is not a valid ${chain === "solana" ? "Solana mint" : "EVM token"} address.`;
    }
    const url = new URL(this.apiUrl + path);
    url.searchParams.set(path === "/verdict" ? "tokenAddress" : "address", tokenAddress);
    url.searchParams.set("chain", chain);
    try {
      const fetchWithPayment = wrapFetchWithPayment(fetch, this.createClient(walletProvider));
      const response = await fetchWithPayment(url.toString(), {
        method: "GET",
        redirect: "manual",
      });
      const text = await response.text();
      if (response.status === 404) {
        return JSON.stringify({
          success: false,
          error: "no data for this token",
          detail: text.slice(0, 300),
        });
      }
      if (!response.ok) {
        return `Error calling ${path}: HTTP ${response.status} ${text.slice(0, 300)}`;
      }
      return JSON.stringify({ success: true, ...JSON.parse(text) });
    } catch (error) {
      return `Error calling ${path}: ${getErrorMessage(error)}`;
    }
  }

  /**
   * Build an x402 client that pays only in USDC on Base, capped at maxPaymentUsdc.
   *
   * @param walletProvider - The paying wallet.
   * @returns The configured client.
   */
  private createClient(walletProvider: EvmWalletProvider): x402Client {
    const client = new x402Client();
    client.setSpendControls({ maxAmountPerPayment: this.maxPaymentUsdc });
    client.registerPolicy((_version, requirements) =>
      requirements.filter(r => r.network === "eip155:8453"),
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

export const tokenVerdictActionProvider = (config?: TokenVerdictConfig) =>
  new TokenVerdictActionProvider(config);
