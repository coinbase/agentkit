import { z } from "zod";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { EvmWalletProvider } from "../../wallet-providers";
import { CheckTokenRiskSchema, KillflagActionProviderConfig } from "./schemas";
import { DEFAULT_MAX_PAYMENT_USDC, KILLFLAG_BASE_URL, PAYMENT_NETWORKS } from "./constants";

/**
 * KillflagActionProvider checks a token for honeypot and rug-pull risks before a swap.
 * Each check simulates a real buy, transfer and sell on chain and returns GO, HOLD or STOP.
 * Checks are paid per call in USDC on Base with x402, from the agent's own wallet. No API key.
 *
 * @augments ActionProvider
 */
export class KillflagActionProvider extends ActionProvider<EvmWalletProvider> {
  private readonly maxPaymentUsdc: number;
  private readonly baseUrl: string;

  /**
   * Constructor for the KillflagActionProvider class.
   *
   * @param config - Optional spend cap and base URL
   */
  constructor(config: KillflagActionProviderConfig = {}) {
    super("killflag", []);
    const envCap = process.env.KILLFLAG_MAX_PAYMENT_USDC;
    this.maxPaymentUsdc =
      config.maxPaymentUsdc ?? (envCap !== undefined ? Number(envCap) : DEFAULT_MAX_PAYMENT_USDC);
    if (!Number.isFinite(this.maxPaymentUsdc) || this.maxPaymentUsdc < 0) {
      throw new Error(
        `Invalid maxPaymentUsdc "${this.maxPaymentUsdc}": must be a non-negative number`,
      );
    }
    this.baseUrl = (config.baseUrl ?? KILLFLAG_BASE_URL).replace(/\/+$/, "");
  }

  /**
   * Checks a token for honeypot and rug-pull risks before a swap.
   *
   * @param walletProvider - The wallet that pays for the check (USDC on Base)
   * @param args - The token address and chain
   * @returns The verdict (GO, HOLD or STOP) with its evidence, as JSON text
   */
  @CreateAction({
    name: "check_token_risk",
    description: `
This tool checks a token for honeypot and rug-pull risks before the agent buys or swaps it.
It simulates a real buy, transfer and sell of the token at the current block and probes for mint, pause,
blacklist, hidden owners, allowance-bypass drainers, upgradeable proxies, buy/sell taxes and pullable liquidity.

Inputs:
- address: the token contract address
- chain: base (default), eth, polygon, arb, op or avax

It returns a verdict of GO, HOLD or STOP with the evidence. Treat STOP (use.block_trade = true) as a hard
block on the trade. GO means no kill flag was found; it is not a guarantee or investment advice.

Each complete check costs 0.05 USDC, paid from the wallet on Base via x402. Bad input or a check that cannot
complete is not charged.
`,
    schema: CheckTokenRiskSchema,
  })
  async checkTokenRisk(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof CheckTokenRiskSchema>,
  ): Promise<string> {
    const url = `${this.baseUrl}/v1/risk?chain=${encodeURIComponent(args.chain ?? "base")}&address=${encodeURIComponent(args.address)}`;
    try {
      const fetchWithPayment = wrapFetchWithPayment(fetch, this.createClient(walletProvider));
      const response = await fetchWithPayment(url, { method: "GET", redirect: "error" });
      const body = await response.text();
      if (!response.ok) {
        return `Error checking token ${args.address} on ${args.chain}: HTTP ${response.status} ${body.slice(0, 500)}`;
      }
      return body;
    } catch (error) {
      return `Error checking token ${args.address} on ${args.chain}: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  /**
   * Payment is made in USDC on Base, so the wallet must be on Base mainnet.
   *
   * @param network - The network to check
   * @returns True if the wallet is on Base mainnet
   */
  supportsNetwork = (network: Network) =>
    network.protocolFamily === "evm" && network.networkId === "base-mainnet";

  /**
   * Builds an x402 client that pays only on Base and never more than the spend cap.
   *
   * @param walletProvider - The paying wallet
   * @returns The configured x402 client
   */
  private createClient(walletProvider: EvmWalletProvider): x402Client {
    const client = new x402Client();
    client.setSpendControls({ maxAmountPerPayment: this.maxPaymentUsdc });
    client.registerPolicy((_version, requirements) =>
      requirements.filter(requirement => PAYMENT_NETWORKS.includes(requirement.network)),
    );
    const account = walletProvider.toSigner();
    registerExactEvmScheme(client, {
      signer: {
        ...account,
        readContract: (readArgs: {
          address: `0x${string}`;
          abi: readonly unknown[];
          functionName: string;
          args?: readonly unknown[];
        }) =>
          walletProvider.readContract({
            address: readArgs.address,
            abi: readArgs.abi as never,
            functionName: readArgs.functionName as never,
            args: readArgs.args as never,
          }),
      },
    });
    return client;
  }
}

export const killflagActionProvider = (config?: KillflagActionProviderConfig) =>
  new KillflagActionProvider(config);
