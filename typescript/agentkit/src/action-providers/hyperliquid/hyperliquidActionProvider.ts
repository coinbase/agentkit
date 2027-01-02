import { z } from "zod";
import { RestClient, type RestClientOptions } from "@siebly/hyperliquid-api";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { sanitizeOnchainMetadata } from "../../utils";
import {
  GetCandlesSchema,
  GetClearinghouseStateSchema,
  GetFundingHistorySchema,
  GetL2BookSchema,
  GetMidsSchema,
  GetOpenOrdersSchema,
  GetPerpMetaAndAssetCtxsSchema,
  GetSpotBalancesSchema,
} from "./schemas";

const HOUR_MS = 60 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 30_000;
const MAX_ERROR_LENGTH = 200;

type ActionResult = Record<string, unknown>;

const asRecord = (value: unknown): ActionResult =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as ActionResult)
    : {};

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const clean = (value: string, maxLength?: number): string =>
  sanitizeOnchainMetadata(value, maxLength);

const pickFields = (value: unknown, fields: readonly string[]): ActionResult => {
  const source = asRecord(value);
  const result: ActionResult = {};
  for (const field of fields) {
    if (!Object.prototype.hasOwnProperty.call(source, field)) continue;
    const item = source[field];
    if (typeof item === "string") {
      result[field] = clean(item);
    } else if (item === null || typeof item === "boolean") {
      result[field] = item;
    } else if (typeof item === "number" && Number.isFinite(item)) {
      result[field] = item;
    }
  }
  return result;
};

const MARGIN_FIELDS = ["accountValue", "totalNtlPos", "totalRawUsd", "totalMarginUsed"];
const ORDER_FIELDS = [
  "coin",
  "side",
  "limitPx",
  "sz",
  "oid",
  "timestamp",
  "triggerCondition",
  "isTrigger",
  "triggerPx",
  "isPositionTpsl",
  "reduceOnly",
  "orderType",
  "origSz",
  "tif",
];

const pickClearinghouseState = (value: unknown): ActionResult => {
  const source = asRecord(value);
  const result = pickFields(source, ["crossMaintenanceMarginUsed", "withdrawable", "time"]);
  for (const field of ["marginSummary", "crossMarginSummary"]) {
    if (source[field] !== undefined) result[field] = pickFields(source[field], MARGIN_FIELDS);
  }
  if (source.assetPositions !== undefined) {
    result.assetPositions = asArray(source.assetPositions).map(item => {
      const entry = asRecord(item);
      const position = asRecord(entry.position);
      const filtered = pickFields(position, [
        "coin",
        "szi",
        "entryPx",
        "positionValue",
        "unrealizedPnl",
        "returnOnEquity",
        "liquidationPx",
        "marginUsed",
        "maxLeverage",
      ]);
      if (position.leverage !== undefined) {
        filtered.leverage = pickFields(position.leverage, ["type", "value", "rawUsd"]);
      }
      if (position.cumFunding !== undefined) {
        filtered.cumFunding = pickFields(position.cumFunding, [
          "allTime",
          "sinceOpen",
          "sinceChange",
        ]);
      }
      return { ...pickFields(entry, ["type"]), position: filtered };
    });
  }
  return result;
};

const pickOrder = (value: unknown, depth = 0): ActionResult => {
  const result = pickFields(value, ORDER_FIELDS);
  const children = asRecord(value).children;
  if (Array.isArray(children) && depth < 1) {
    result.children = children.map(child => pickOrder(child, depth + 1));
  }
  return result;
};

const pickSpotBalances = (value: unknown): ActionResult => {
  const source = asRecord(value);
  const result: ActionResult = {};
  if (source.balances !== undefined) {
    result.balances = asArray(source.balances).map(balance =>
      pickFields(balance, ["coin", "token", "total", "hold", "entryNtl"]),
    );
  }
  return result;
};

const validateBaseUrl = (value: string | undefined): void => {
  if (value === undefined) return;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Hyperliquid base URL must be a valid HTTPS URL");
  }
  if (url.protocol !== "https:" || !/^https:\/\//i.test(value) || url.username || url.password) {
    throw new Error("Hyperliquid base URL must use HTTPS and must not contain credentials");
  }
};

/**
 * Configuration for the Hyperliquid action provider.
 */
export interface HyperliquidConfig {
  /** Use an existing Siebly Hyperliquid SDK client (shared instance, custom timeout or base URL). */
  client?: RestClient;
  /** Options passed to a new RestClient. Ignored when client is set. */
  clientOptions?: RestClientOptions;
  /** Shortcut for clientOptions.testnet. Reads Hyperliquid testnet instead of mainnet. */
  testnet?: boolean;
  /** Request and action timeout in milliseconds, from 1 to 30000. Defaults to 10000. */
  timeoutMs?: number;
}

const pickCoins = (coins?: string[] | null) =>
  coins && coins.length ? new Set(coins.map(c => c.toUpperCase())) : null;

/**
 * HyperliquidActionProvider is a read-only action provider for Hyperliquid market and account data,
 * built on the Siebly Hyperliquid SDK (@siebly/hyperliquid-api).
 *
 * No API key or private key is needed: every action reads public Hyperliquid data.
 */
export class HyperliquidActionProvider extends ActionProvider {
  private readonly client: RestClient;
  private readonly timeoutMs: number;

  /**
   * Constructs a new HyperliquidActionProvider.
   *
   * @param config - Optional configuration for the provider.
   */
  constructor(config: HyperliquidConfig = {}) {
    super("hyperliquid", []);
    const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
      throw new Error("Hyperliquid timeoutMs must be an integer between 1 and 30000");
    }
    this.timeoutMs = timeoutMs;
    validateBaseUrl(config.clientOptions?.baseUrl);
    if (config.client) {
      validateBaseUrl(config.client.baseUrl);
      this.client = config.client;
    } else {
      this.client = new RestClient(
        {
          ...(config.clientOptions ?? {}),
          ...(config.testnet !== undefined ? { testnet: config.testnet } : {}),
        },
        { timeout: timeoutMs, maxRedirects: 0 },
      );
    }
  }

  /**
   * Gets current mid prices for Hyperliquid markets.
   *
   * @param args - The arguments for the action.
   * @returns The mid prices as stringified JSON.
   */
  @CreateAction({
    name: "get_mids",
    description:
      "Get current mid prices for Hyperliquid perp markets (and spot markets).\n\n" +
      "Inputs:\n" +
      '- coins: Optional list of coins to return, for example ["BTC", "ETH"]\n' +
      "- limit: Maximum number of coins to return (default 50, max 500)\n",
    schema: GetMidsSchema,
  })
  async getMids(args: z.infer<typeof GetMidsSchema>): Promise<string> {
    return this.respond(async () => {
      const mids = await this.client.getAllMids();
      const wanted = pickCoins(args.coins);
      const entries = Object.entries(mids).filter(
        ([name]) => !wanted || wanted.has(name.toUpperCase()),
      );
      return {
        total: Object.keys(mids).length,
        returned: Math.min(args.limit, entries.length),
        mids: Object.fromEntries(entries.slice(0, args.limit)),
      };
    });
  }

  /**
   * Gets the level 2 order book snapshot for one coin.
   *
   * @param args - The arguments for the action.
   * @returns The order book as stringified JSON.
   */
  @CreateAction({
    name: "get_l2_book",
    description:
      "Get the level 2 order book snapshot for one Hyperliquid coin, with bids, asks and the spread.\n\n" +
      "Inputs:\n" +
      "- coin: Coin name, for example BTC or ETH\n" +
      "- levels: Levels per side to return (default 5, max 20)\n" +
      "- nSigFigs: Optional price aggregation, 2 to 5 significant figures\n",
    schema: GetL2BookSchema,
  })
  async getL2Book(args: z.infer<typeof GetL2BookSchema>): Promise<string> {
    return this.respond(async () => {
      const book = await this.client.getOrderBook({
        coin: args.coin,
        nSigFigs: args.nSigFigs ?? null,
      });
      if (!book) {
        throw new Error(
          "No order book returned for " + args.coin + ". Check the coin name, for example BTC.",
        );
      }
      const [bids, asks] = book.levels;
      const bestBid = Number(bids[0]?.px);
      const bestAsk = Number(asks[0]?.px);
      return {
        coin: book.coin,
        time: book.time,
        spread: bestBid && bestAsk ? Number((bestAsk - bestBid).toPrecision(6)) : null,
        bids: bids.slice(0, args.levels),
        asks: asks.slice(0, args.levels),
      };
    });
  }

  /**
   * Gets OHLCV candles for one coin.
   *
   * @param args - The arguments for the action.
   * @returns The candles as stringified JSON.
   */
  @CreateAction({
    name: "get_candles",
    description:
      "Get OHLCV candles for one Hyperliquid coin at a chosen interval. The most recent 5000 candles are available.\n\n" +
      "Inputs:\n" +
      "- coin: Coin name, for example BTC or ETH\n" +
      "- interval: Candle interval, for example 1m, 15m, 1h, 4h or 1d (default 1h)\n" +
      "- lookbackHours: How far back to start, in hours (default 24)\n" +
      "- limit: Maximum candles to return, newest last (default 24, max 500)\n",
    schema: GetCandlesSchema,
  })
  async getCandles(args: z.infer<typeof GetCandlesSchema>): Promise<string> {
    return this.respond(async () => {
      const candles = await this.client.getCandles({
        coin: args.coin,
        interval: args.interval,
        startTime: Date.now() - args.lookbackHours * HOUR_MS,
      });
      const rows = candles.slice(-args.limit).map(c => ({
        openTime: c.t,
        closeTime: c.T,
        open: c.o,
        high: c.h,
        low: c.l,
        close: c.c,
        volume: c.v,
        trades: c.n,
      }));
      return { coin: args.coin, interval: args.interval, returned: rows.length, candles: rows };
    });
  }

  /**
   * Gets the perp universe with live asset contexts.
   *
   * @param args - The arguments for the action.
   * @returns The markets as stringified JSON.
   */
  @CreateAction({
    name: "get_perp_meta_and_asset_ctxs",
    description:
      "Get the Hyperliquid perp universe with live market data: mark, oracle and mid price, funding rate, open interest, 24h volume and max leverage, sorted by 24h notional volume.\n\n" +
      "Inputs:\n" +
      "- coins: Optional list of coins to return\n" +
      "- limit: Maximum markets to return (default 20, max 300)\n",
    schema: GetPerpMetaAndAssetCtxsSchema,
  })
  async getPerpMetaAndAssetCtxs(
    args: z.infer<typeof GetPerpMetaAndAssetCtxsSchema>,
  ): Promise<string> {
    return this.respond(async () => {
      const [meta, ctxs] = await this.client.getPerpAssetContexts();
      const wanted = pickCoins(args.coins);
      const rows = meta.universe
        .map((asset, i) => ({ asset, ctx: ctxs[i] }))
        .filter(({ asset }) => !wanted || wanted.has(asset.name.toUpperCase()))
        .sort((a, b) => Number(b.ctx.dayNtlVlm) - Number(a.ctx.dayNtlVlm))
        .slice(0, args.limit)
        .map(({ asset, ctx }) => ({
          coin: asset.name,
          maxLeverage: asset.maxLeverage,
          szDecimals: asset.szDecimals,
          markPx: ctx.markPx,
          oraclePx: ctx.oraclePx,
          midPx: ctx.midPx,
          funding: ctx.funding,
          openInterest: ctx.openInterest,
          dayNtlVlm: ctx.dayNtlVlm,
          prevDayPx: ctx.prevDayPx,
        }));
      return { totalMarkets: meta.universe.length, returned: rows.length, markets: rows };
    });
  }

  /**
   * Gets historical funding rates for one perp coin.
   *
   * @param args - The arguments for the action.
   * @returns The funding history as stringified JSON.
   */
  @CreateAction({
    name: "get_funding_history",
    description:
      "Get historical hourly funding rates for one Hyperliquid perp coin.\n\n" +
      "Inputs:\n" +
      "- coin: Coin name, for example BTC or ETH\n" +
      "- lookbackHours: How far back to start, in hours (default 24)\n" +
      "- limit: Maximum funding rows to return, newest last (default 24, max 500)\n",
    schema: GetFundingHistorySchema,
  })
  async getFundingHistory(args: z.infer<typeof GetFundingHistorySchema>): Promise<string> {
    return this.respond(async () => {
      const rows = await this.client.getFundingHistory({
        coin: args.coin,
        startTime: Date.now() - args.lookbackHours * HOUR_MS,
      });
      return {
        coin: clean(args.coin),
        returned: Math.min(args.limit, rows.length),
        funding: rows
          .slice(-args.limit)
          .map(row => pickFields(row, ["coin", "fundingRate", "premium", "time"])),
      };
    });
  }

  /**
   * Gets the public perp account summary for an address.
   *
   * @param args - The arguments for the action.
   * @returns The clearinghouse state as stringified JSON.
   */
  @CreateAction({
    name: "get_clearinghouse_state",
    description:
      "Get the public perp account summary (clearinghouse state) for a Hyperliquid address: margin summary, withdrawable balance and open positions. Read-only, no key needed.\n\n" +
      "Inputs:\n" +
      "- address: Public account address (0x followed by 40 hex characters)\n",
    schema: GetClearinghouseStateSchema,
  })
  async getClearinghouseState(args: z.infer<typeof GetClearinghouseStateSchema>): Promise<string> {
    return this.respond(async () => ({
      address: clean(args.address),
      clearinghouseState: pickClearinghouseState(
        await this.client.getPerpAccountSummary({ user: args.address }),
      ),
    }));
  }

  /**
   * Gets the open orders for a public address.
   *
   * @param args - The arguments for the action.
   * @returns The open orders as stringified JSON.
   */
  @CreateAction({
    name: "get_open_orders",
    description:
      "Get the open orders for a public Hyperliquid address, including trigger price, order type and reduce-only fields.\n\n" +
      "Inputs:\n" +
      "- address: Public account address (0x followed by 40 hex characters)\n" +
      "- limit: Maximum orders to return (default 25, max 200)\n",
    schema: GetOpenOrdersSchema,
  })
  async getOpenOrders(args: z.infer<typeof GetOpenOrdersSchema>): Promise<string> {
    return this.respond(async () => {
      const orders = await this.client.getFrontendOpenOrders({ user: args.address });
      return {
        address: clean(args.address),
        total: orders.length,
        returned: Math.min(args.limit, orders.length),
        orders: orders.slice(0, args.limit).map(order => pickOrder(order)),
      };
    });
  }

  /**
   * Gets the spot token balances for a public address.
   *
   * @param args - The arguments for the action.
   * @returns The spot balances as stringified JSON.
   */
  @CreateAction({
    name: "get_spot_balances",
    description:
      "Get the spot token balances for a public Hyperliquid address. Read-only, no key needed.\n\n" +
      "Inputs:\n" +
      "- address: Public account address (0x followed by 40 hex characters)\n",
    schema: GetSpotBalancesSchema,
  })
  async getSpotBalances(args: z.infer<typeof GetSpotBalancesSchema>): Promise<string> {
    return this.respond(async () => ({
      address: clean(args.address),
      spotBalances: pickSpotBalances(await this.client.getSpotBalances({ user: args.address })),
    }));
  }

  /**
   * Checks if the Hyperliquid action provider supports the given network.
   *
   * @param _network - The network to check.
   * @returns True, as Hyperliquid data is read over its own HTTP API on any network.
   */
  supportsNetwork = (_network: Network) => true;

  /**
   * Runs a read and returns stringified JSON. SDK or network errors come back as
   * { success: false, error } so the agent can read them and recover.
   *
   * @param fn - The read to run.
   * @returns The result as stringified JSON.
   */
  private async respond(fn: () => Promise<ActionResult>): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Request timed out after " + this.timeoutMs + " ms")),
          this.timeoutMs,
        );
      });
      const data = await Promise.race([Promise.resolve().then(fn), timeout]);
      return JSON.stringify({ success: true, ...data });
    } catch (error) {
      const e = error as { status?: number; response?: { status?: number }; message?: unknown };
      const rateLimited = e?.status === 429 || e?.response?.status === 429;
      const message = rateLimited
        ? "Hyperliquid rate limit reached (HTTP 429). Wait a minute and try again, or ask for fewer rows."
        : typeof e?.message === "string"
          ? e.message
          : String(error);
      return JSON.stringify({
        success: false,
        error: "Hyperliquid request failed: " + clean(message, MAX_ERROR_LENGTH),
      });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

export const hyperliquidActionProvider = (config?: HyperliquidConfig) =>
  new HyperliquidActionProvider(config);
