import { z } from "zod";
import { erc20Abi, parseUnits, type Hex } from "viem";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { EvmWalletProvider } from "../../wallet-providers";
import { sanitizeOnchainMetadata } from "../../utils";
import { ROBINHOOD_CHAIN_ID, USDG, USDG_DECIMALS } from "./constants";
import {
  BuiltSwapSchema,
  GetTrnchHeatSchema,
  GetTrnchStatsSchema,
  HeatResponseSchema,
  RegisterKeySchema,
  RegisterMessageSchema,
  StatsResponseSchema,
  TrnchBuySchema,
  TrnchSellSchema,
} from "./schemas";
import {
  capFeed,
  checkBuiltSwap,
  isRegisterMessage,
  sendAndConfirm,
  simulateSwap,
  trnchRequest,
  type SwapIntent,
} from "./utils";

/**
 * Configuration for the TrnchActionProvider.
 */
export interface TrnchActionProviderConfig {
  /**
   * TRNCH bot API key. Optional: without it, a key is created on first use by signing a message with the wallet (no funds move).
   */
  apiKey?: string;
}

/**
 * TrnchActionProvider trades new Robinhood Chain tokens through TRNCH (https://trnch.fun):
 * a live feed of launches screened by TIA and the best route across nine routers. Non-custodial.
 */
export class TrnchActionProvider extends ActionProvider<EvmWalletProvider> {
  #apiKey: string | undefined;

  /**
   * Constructor for the TrnchActionProvider.
   *
   * @param config - Configuration for the provider.
   */
  constructor(config: TrnchActionProviderConfig = {}) {
    super("trnch", []);
    this.#apiKey = config.apiKey || process.env.TRNCH_API_KEY;
  }

  /**
   * Gets live TRNCH numbers for the last 24 hours.
   *
   * @param _walletProvider - The wallet provider (unused).
   * @param _args - No input.
   * @returns The stats as JSON.
   */
  @CreateAction({
    name: "get_trnch_stats",
    description: `
This tool returns TRNCH live numbers for the last 24 hours on Robinhood Chain: tokens spotted, tokens kept out as High risk by TIA, rugs detected, median detection delay in seconds and the bot fee. No API key needed.`,
    schema: GetTrnchStatsSchema,
  })
  async getStats(
    _walletProvider: EvmWalletProvider,
    _args: z.infer<typeof GetTrnchStatsSchema>,
  ): Promise<string> {
    return this.#run(() => trnchRequest(StatsResponseSchema, "/stats"));
  }

  /**
   * Gets the live TRNCH Heat feed.
   *
   * @param walletProvider - The wallet provider, used to create an API key if needed.
   * @param args - The input arguments for the action.
   * @returns The feed as JSON.
   */
  @CreateAction({
    name: "get_trnch_heat",
    description: `
This tool returns the TRNCH Heat: new Robinhood Chain tokens screened by TIA (rugs, honeypots, scam contracts, heavy sell taxes and copycats are kept out), ranked live.

Each token has an opaque id to pass to trnch_buy, with price, liquidity, volume and price changes. The "new" list holds just-spotted tokens, not yet screened (higher risk).
Pass nextSince back as since to get only new entries.`,
    schema: GetTrnchHeatSchema,
  })
  async getHeat(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof GetTrnchHeatSchema>,
  ): Promise<string> {
    return this.#run(async () => {
      const key = await this.#key(walletProvider);
      const since = args.since ? `?since=${encodeURIComponent(args.since)}` : "";
      return capFeed(await trnchRequest(HeatResponseSchema, `/heat${since}`, {}, key));
    });
  }

  /**
   * Buys a token through TRNCH with USDG.
   *
   * @param walletProvider - The wallet provider that sends the transactions.
   * @param args - The input arguments for the action.
   * @returns The transaction hash as JSON.
   */
  @CreateAction({
    name: "trnch_buy",
    description: `
This tool buys a Robinhood Chain token through TRNCH, paid in USDG.

It compares nine routers, checks and simulates the swap, sends the approval if needed, then the swap from this wallet. Returns the transaction hash and tokenOut, the address of the token bought (needed to sell it).
Tokens kept out by TIA are refused. The TRNCH fee (0.1% to 0.5%) is already deducted from the quote.
Inputs: tokenId (from get_trnch_heat) or token (address), amountUsd, optional slippageBps.`,
    schema: TrnchBuySchema,
  })
  async buy(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof TrnchBuySchema>,
  ): Promise<string> {
    return this.#run(() =>
      this.#swap(
        walletProvider,
        "/buy",
        {
          ...(args.tokenId ? { tokenId: args.tokenId } : { token: args.token }),
          amountUsd: args.amountUsd,
          slippageBps: args.slippageBps,
        },
        {
          tokenIn: USDG,
          tokenOut: args.tokenId ? null : (args.token as Hex),
          maxAmountIn: parseUnits(args.amountUsd.toFixed(USDG_DECIMALS), USDG_DECIMALS),
          slippageBps: args.slippageBps,
        },
      ),
    );
  }

  /**
   * Sells a token through TRNCH for USDG.
   *
   * @param walletProvider - The wallet provider that sends the transactions.
   * @param args - The input arguments for the action.
   * @returns The transaction hash as JSON.
   */
  @CreateAction({
    name: "trnch_sell",
    description: `
This tool sells a Robinhood Chain token for USDG through TRNCH: a percent of this wallet's balance, best route across nine routers, checked and simulated before the approval and the swap are sent from this wallet. Returns the transaction hash.
The TRNCH fee (0.1% to 0.5%) is already deducted from the quote.
Inputs: token (address), percent, optional slippageBps.`,
    schema: TrnchSellSchema,
  })
  async sell(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof TrnchSellSchema>,
  ): Promise<string> {
    return this.#run(async () => {
      const tokenIn = args.token as Hex;
      const balance = await walletProvider.readContract({
        address: tokenIn,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [walletProvider.getAddress() as Hex],
      });
      // Percent with six decimals, in integers.
      const share = BigInt(Math.round(args.percent * 1_000_000));
      const maxAmountIn = args.percent === 100 ? balance : (balance * share) / 100_000_000n + 1n;
      if (balance === 0n) throw new Error("this wallet does not hold the token");
      return this.#swap(
        walletProvider,
        "/sell",
        { token: args.token, percent: args.percent, slippageBps: args.slippageBps },
        { tokenIn, tokenOut: USDG, maxAmountIn, slippageBps: args.slippageBps },
      );
    });
  }

  /**
   * Checks if the TRNCH action provider supports the given network (Robinhood Chain only).
   *
   * @param network - The network to check.
   * @returns True on Robinhood Chain.
   */
  supportsNetwork = (network: Network) =>
    network.protocolFamily === "evm" && network.chainId === ROBINHOOD_CHAIN_ID;

  /**
   * Runs an action and returns its result or error as JSON.
   *
   * @param fn - The action body.
   * @returns JSON string.
   */
  async #run(fn: () => Promise<object>): Promise<string> {
    try {
      return JSON.stringify({ success: true, ...(await fn()) });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return JSON.stringify({ success: false, error: sanitizeOnchainMetadata(reason, 300) });
    }
  }

  /**
   * Returns the API key, creating one by wallet signature if none was given.
   *
   * @param walletProvider - The wallet provider that signs.
   * @returns The API key.
   */
  async #key(walletProvider: EvmWalletProvider): Promise<string> {
    if (this.#apiKey) return this.#apiKey;
    const wallet = walletProvider.getAddress();
    const { message } = await trnchRequest(RegisterMessageSchema, `/register?wallet=${wallet}`);
    if (!isRegisterMessage(message, wallet))
      throw new Error("refused: unexpected registration message, nothing was signed");
    const signature = await walletProvider.signMessage(message);
    const { key } = await trnchRequest(RegisterKeySchema, "/register", {
      method: "POST",
      body: JSON.stringify({ wallet, message, signature, label: "agentkit" }),
    });
    this.#apiKey = key;
    return key;
  }

  /**
   * Gets a swap from TRNCH, checks it, simulates it, then sends the approval (if any) and the swap.
   *
   * @param walletProvider - The wallet provider that sends.
   * @param path - The API path.
   * @param body - The request body.
   * @param intent - What the caller asked for.
   * @returns The hash, the router and the token received.
   */
  async #swap(
    walletProvider: EvmWalletProvider,
    path: "/buy" | "/sell",
    body: object,
    intent: SwapIntent,
  ) {
    const key = await this.#key(walletProvider);
    const built = await trnchRequest(
      BuiltSwapSchema,
      path,
      { method: "POST", body: JSON.stringify(body) },
      key,
    );
    const swap = checkBuiltSwap(built, intent, walletProvider.getAddress());
    const { tokenOut } = await simulateSwap(walletProvider, swap, intent);

    if (swap.approval) await sendAndConfirm(walletProvider, "approval", swap.approval);
    const txHash = await sendAndConfirm(walletProvider, "swap", swap.tx);
    // Reporting the hash is optional: the swap is already final.
    await trnchRequest(
      z.unknown(),
      "/confirm",
      { method: "POST", body: JSON.stringify({ txHash }) },
      key,
    ).catch(() => undefined);
    return { txHash, router: swap.router, tokenIn: intent.tokenIn, tokenOut };
  }
}

/**
 * Creates a new TrnchActionProvider.
 *
 * @param config - Optional configuration for the provider.
 * @returns A new TrnchActionProvider.
 */
export const trnchActionProvider = (config: TrnchActionProviderConfig = {}) =>
  new TrnchActionProvider(config);
