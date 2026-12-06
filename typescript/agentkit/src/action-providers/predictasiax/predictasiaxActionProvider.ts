import { createHmac, randomUUID } from "crypto";
import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import {
  CancelOrderSchema,
  EmptySchema,
  ListEventsSchema,
  MarketIdSchema,
  PlaceOrderSchema,
  PriceHistorySchema,
  SearchMarketsSchema,
} from "./schemas";
import { API_KEY_MISSING_ERROR, PREDICTASIAX_API_URL } from "./constants";
import {
  PredictAsiaXActionProviderConfig,
  PredictAsiaXBookLevel,
  PredictAsiaXPricePoint,
} from "./types";

type Query = Record<string, string | number | undefined>;

/**
 * PredictAsiaXActionProvider lets an agent read PredictAsiaX prediction markets (binary YES/NO
 * markets settled in USDT) and, with an API key, check its balance and positions and place or
 * cancel limit orders.
 *
 * @augments ActionProvider
 */
export class PredictAsiaXActionProvider extends ActionProvider {
  private readonly apiKey?: string;
  private readonly apiKeyId?: string;
  private readonly baseUrl: string;

  /**
   * Constructor for the PredictAsiaXActionProvider class.
   *
   * @param config - The configuration options for the PredictAsiaXActionProvider
   */
  constructor(config: PredictAsiaXActionProviderConfig = {}) {
    super("predictasiax", []);
    this.apiKey = config.apiKey || process.env.PAX_API_KEY || undefined;
    this.apiKeyId = config.apiKeyId || process.env.PAX_API_KEY_ID || undefined;
    this.baseUrl = (config.baseUrl || process.env.PAX_API_URL || PREDICTASIAX_API_URL).replace(
      /\/+$/,
      "",
    );
  }

  /**
   * Searches markets by title, category or both.
   *
   * @param args - The search arguments
   * @returns A JSON string with the matching markets
   */
  @CreateAction({
    name: "search_markets",
    description: `
Searches PredictAsiaX prediction markets. Each market is a YES/NO question settled in USDT.
Returns for each market: id, title, category, status, YES and NO prices (0-1, the implied probability),
volume and open interest in USDT, and the close time.
Use the returned id with the other predictasiax actions.`,
    schema: SearchMarketsSchema,
  })
  async searchMarkets(args: z.infer<typeof SearchMarketsSchema>): Promise<string> {
    try {
      const body = await this.request("GET", "/markets", {
        q: args.query,
        category: args.category,
        limit: args.limit,
      });
      const data = unwrap(body);
      const markets = asList(data.markets).map(summarizeMarket);
      return JSON.stringify({ count: markets.length, markets }, null, 2);
    } catch (error) {
      return formatError("searching markets", error);
    }
  }

  /**
   * Lists grouped events and their markets.
   *
   * @param args - The list arguments
   * @returns A JSON string with the events
   */
  @CreateAction({
    name: "list_events",
    description: `
Lists PredictAsiaX events. An event groups related markets, e.g. one market per candidate of an election.
Returns for each event: id, title, category, total volume, and its leading markets with their YES prices.`,
    schema: ListEventsSchema,
  })
  async listEvents(args: z.infer<typeof ListEventsSchema>): Promise<string> {
    try {
      const body = await this.request("GET", "/events", { limit: args.limit });
      const events = asList(unwrap(body).events).map(event => ({
        id: event.id,
        title: event.title,
        category: event.category,
        status: event.status,
        totalVolume: event.total_volume,
        markets: asList(event.markets ?? event.top_markets).map(market => ({
          id: market.id,
          title: market.title,
          yesPrice: market.yes_price,
        })),
      }));
      return JSON.stringify({ count: events.length, events }, null, 2);
    } catch (error) {
      return formatError("listing events", error);
    }
  }

  /**
   * Gets one market.
   *
   * @param args - The market id
   * @returns A JSON string with the market
   */
  @CreateAction({
    name: "get_market",
    description: `
Gets one PredictAsiaX market by id: title, question, category, status, YES and NO prices,
volume and open interest in USDT, and the close time.`,
    schema: MarketIdSchema,
  })
  async getMarket(args: z.infer<typeof MarketIdSchema>): Promise<string> {
    try {
      const body = await this.request("GET", `/markets/${encodeURIComponent(args.marketId)}`);
      const market = unwrap(body).market as Record<string, unknown> | undefined;
      if (!market) {
        return `Market ${args.marketId} was not found.`;
      }
      return JSON.stringify({ ...summarizeMarket(market), question: market.question }, null, 2);
    } catch (error) {
      return formatError("fetching the market", error);
    }
  }

  /**
   * Gets the order book of a market for both outcomes.
   *
   * @param args - The market id
   * @returns A JSON string with the YES and NO books
   */
  @CreateAction({
    name: "get_order_book",
    description: `
Gets the order book of a PredictAsiaX market. Prices are USDT per share; sizes are shares.
Returns the YES book and the NO book (the NO book is the mirror of the YES book: a NO bid at q is a YES ask at 1 - q),
plus the mid price of YES.`,
    schema: MarketIdSchema,
  })
  async getOrderBook(args: z.infer<typeof MarketIdSchema>): Promise<string> {
    try {
      const body = await this.request(
        "GET",
        `/markets/${encodeURIComponent(args.marketId)}/orderbook`,
      );
      const book = unwrap(body);
      const bids = levels(book.bids);
      const asks = levels(book.asks);
      const mirror = (side: PredictAsiaXBookLevel[]) =>
        side.map(level => ({ price: round4(1 - Number(level.price)), size: Number(level.size) }));
      return JSON.stringify(
        {
          marketId: args.marketId,
          mid: book.mid ?? null,
          yes: { bids, asks },
          no: { bids: mirror(asks), asks: mirror(bids) },
        },
        null,
        2,
      );
    } catch (error) {
      return formatError("fetching the order book", error);
    }
  }

  /**
   * Gets the YES probability history of a market.
   *
   * @param args - The market id and range
   * @returns A JSON string with the history summary and points
   */
  @CreateAction({
    name: "get_price_history",
    description: `
Gets the YES probability history of a PredictAsiaX market over a window (1h, 6h, 1d, 7d, 30d or 90d).
Returns the first, last, high and low probability and up to 50 evenly spaced points (time in ms since epoch).`,
    schema: PriceHistorySchema,
  })
  async getPriceHistory(args: z.infer<typeof PriceHistorySchema>): Promise<string> {
    try {
      const body = await this.request(
        "GET",
        `/markets/${encodeURIComponent(args.marketId)}/price-history`,
        { range: args.range },
      );
      const raw = Array.isArray(body) ? body : asList(unwrap(body).points ?? unwrap(body).history);
      const points = (raw as unknown as PredictAsiaXPricePoint[])
        .filter(point => Number.isFinite(point.probability) && Number.isFinite(point.time))
        .sort((a, b) => a.time - b.time);
      if (points.length === 0) {
        return JSON.stringify({ marketId: args.marketId, range: args.range, points: [] });
      }
      const values = points.map(point => point.probability);
      const step = Math.max(1, Math.ceil(points.length / 50));
      const sampled = points.filter((_, i) => i % step === 0 || i === points.length - 1);
      return JSON.stringify(
        {
          marketId: args.marketId,
          range: args.range,
          first: values[0],
          last: values[values.length - 1],
          high: Math.max(...values),
          low: Math.min(...values),
          points: sampled,
        },
        null,
        2,
      );
    } catch (error) {
      return formatError("fetching the price history", error);
    }
  }

  /**
   * Gets the USDT balance of the API key's account.
   *
   * @param _ - No input
   * @returns A JSON string with the balances
   */
  @CreateAction({
    name: "get_balance",
    description: `
Gets the trading balance of the configured PredictAsiaX account: free, reserved (in open orders) and total USDT.
Requires PAX_API_KEY.`,
    schema: EmptySchema,
  })
  async getBalance(_: z.infer<typeof EmptySchema>): Promise<string> {
    try {
      const body = await this.request("GET", "/balance", undefined, undefined, true);
      const balances = asList(unwrap(body).balances).map(row => ({
        asset: row.asset,
        free: row.free,
        reserved: row.reserved,
        total: row.total,
      }));
      return JSON.stringify({ balances }, null, 2);
    } catch (error) {
      return formatError("fetching the balance", error);
    }
  }

  /**
   * Gets the open positions of the API key's account.
   *
   * @param _ - No input
   * @returns A JSON string with the positions
   */
  @CreateAction({
    name: "get_positions",
    description: `
Gets the open positions of the configured PredictAsiaX account: market id, outcome (YES or NO),
shares held, average entry price and notional in USDT. Requires PAX_API_KEY.`,
    schema: EmptySchema,
  })
  async getPositions(_: z.infer<typeof EmptySchema>): Promise<string> {
    try {
      const body = await this.request("GET", "/positions", undefined, undefined, true);
      const positions = asList(unwrap(body).positions).map(row => ({
        marketId: row.market_id,
        outcome: row.side,
        shares: row.lots,
        averagePrice: row.avg_price,
        notional: row.notional,
      }));
      return JSON.stringify({ count: positions.length, positions }, null, 2);
    } catch (error) {
      return formatError("fetching positions", error);
    }
  }

  /**
   * Places a limit order.
   *
   * @param args - The order
   * @returns A JSON string with the order id, status and fills
   */
  @CreateAction({
    name: "place_limit_order",
    description: `
Places a limit order on a PredictAsiaX market with the configured account. Requires PAX_API_KEY.
Inputs: marketId, outcome ('yes' or 'no'), side ('buy' or 'sell'), size in shares, price in USDT per share
(0.0001-0.9999; between 0.04 and 0.96 use 0.01 steps, outside that range 0.001 steps), and optional postOnly.
Buying an outcome at price p costs size * p USDT and each share pays 1 USDT if that outcome wins.
This spends real funds: confirm the market, outcome, side, size and price with the user before calling it.
Returns the order id, its status (OPEN, PARTIAL, FILLED or REJECTED) and any immediate fills.`,
    schema: PlaceOrderSchema,
  })
  async placeLimitOrder(args: z.infer<typeof PlaceOrderSchema>): Promise<string> {
    const tickError = checkTick(args.price);
    if (tickError) {
      return `Error placing the order: ${tickError}`;
    }
    try {
      const order = {
        market_id: args.marketId,
        side: args.outcome,
        action: args.side,
        order_type: args.postOnly ? "post_only" : "limit",
        size: String(args.size),
        price: String(args.price),
        client_order_id: `agentkit-${randomUUID()}`,
      };
      const body = await this.request("POST", "/orders", undefined, order, true);
      const data = unwrap(body);
      const fills = [...asList(data.fills), ...asList(data.mint_fills)].map(fill => ({
        size: fill.size,
        price: fill.price,
      }));
      return JSON.stringify(
        {
          orderId: data.order_id ?? data.id ?? null,
          status: data.status ?? null,
          restingSize: data.resting_size ?? null,
          rejectReason: data.reject_reason ?? null,
          clientOrderId: order.client_order_id,
          fills,
        },
        null,
        2,
      );
    } catch (error) {
      return formatError("placing the order", error);
    }
  }

  /**
   * Cancels a resting order.
   *
   * @param args - The order id
   * @returns A string describing the result
   */
  @CreateAction({
    name: "cancel_order",
    description: `
Cancels one resting order of the configured PredictAsiaX account by its order id. Requires PAX_API_KEY.`,
    schema: CancelOrderSchema,
  })
  async cancelOrder(args: z.infer<typeof CancelOrderSchema>): Promise<string> {
    try {
      const body = await this.request(
        "DELETE",
        `/orders/${encodeURIComponent(args.orderId)}`,
        undefined,
        undefined,
        true,
      );
      const data = unwrap(body);
      if (data.cancelled === true) {
        return `Order ${args.orderId} cancelled.`;
      }
      return `Order ${args.orderId} was not cancelled (current status: ${String(data.current_status ?? "unknown")}).`;
    } catch (error) {
      return formatError("cancelling the order", error);
    }
  }

  /**
   * Checks if the action provider supports the given network.
   * PredictAsiaX is reached over its HTTP API, so it works with any network.
   *
   * @param _ - The network to check
   * @returns Always true
   */
  supportsNetwork(_: Network): boolean {
    return true;
  }

  /**
   * Sends a request to the PredictAsiaX API.
   *
   * @param method - HTTP method
   * @param path - Path below /v1, starting with '/'
   * @param query - Query parameters; undefined values are dropped
   * @param body - JSON body for POST requests
   * @param authenticated - Whether the request needs the API key
   * @returns The parsed JSON response
   */
  private async request(
    method: "GET" | "POST" | "DELETE",
    path: string,
    query?: Query,
    body?: Record<string, unknown>,
    authenticated = false,
  ): Promise<Record<string, unknown>> {
    const entries = Object.entries(query ?? {})
      .filter(([, value]) => value !== undefined && value !== "")
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const search = new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString();
    const pathWithQuery = search ? `${path}?${search}` : path;
    const bodyText = body === undefined ? undefined : JSON.stringify(body);
    const headers: Record<string, string> = { Accept: "application/json" };
    if (bodyText !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (method !== "GET") {
      headers["Idempotency-Key"] = `agentkit-${randomUUID()}`;
    }
    if (authenticated) {
      Object.assign(headers, this.authHeaders(method, pathWithQuery, bodyText ?? ""));
    }
    const response = await fetch(`${this.baseUrl}${pathWithQuery}`, {
      method,
      headers,
      body: bodyText,
    });
    const text = await response.text();
    let parsed: unknown = undefined;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = undefined;
    }
    if (!response.ok) {
      const error = (parsed as Record<string, unknown> | undefined)?.error;
      const code =
        typeof error === "string"
          ? error
          : ((error as Record<string, unknown> | undefined)?.code as string | undefined);
      const message = (error as Record<string, unknown> | undefined)?.message;
      throw new Error(
        `HTTP ${response.status}${code ? ` ${code}` : ""}${message ? `: ${String(message)}` : ""}`,
      );
    }
    if (parsed === undefined) {
      throw new Error("the API returned a response that is not JSON");
    }
    return parsed as Record<string, unknown>;
  }

  /**
   * Builds the authentication headers of a private request.
   *
   * @param method - HTTP method
   * @param pathWithQuery - Path below /v1 with its sorted query string
   * @param body - Request body, or an empty string
   * @returns The headers to add
   */
  private authHeaders(method: string, pathWithQuery: string, body: string): Record<string, string> {
    if (!this.apiKey) {
      throw new Error(API_KEY_MISSING_ERROR);
    }
    if (!this.apiKeyId) {
      return { Authorization: `Bearer ${this.apiKey}` };
    }
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = randomUUID().replace(/-/g, "");
    const canonical = [timestamp, nonce, method, `/v1${pathWithQuery}`, body].join("\n");
    const signature = createHmac("sha256", this.apiKey).update(canonical).digest("base64");
    return {
      "PAX-ADDRESS": this.apiKeyId,
      "PAX-TIMESTAMP": timestamp,
      "PAX-NONCE": nonce,
      "PAX-SIGNATURE": signature,
    };
  }
}

/**
 * Returns the `data` object of an API envelope, or the body itself when it has none.
 *
 * @param body - The parsed response
 * @returns The payload
 */
function unwrap(body: unknown): Record<string, unknown> {
  const record = (body ?? {}) as Record<string, unknown>;
  const data = record.data;
  return data && typeof data === "object" && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : record;
}

/**
 * Returns a value as a list of records (an empty list when it is not a list).
 *
 * @param value - The value
 * @returns The list
 */
function asList(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
}

/**
 * Picks the fields of a market that an agent needs.
 *
 * @param market - A market from the API
 * @returns The summary
 */
function summarizeMarket(market: Record<string, unknown>): Record<string, unknown> {
  const prices = (market.prices ?? {}) as Record<string, unknown>;
  const closes = market.closes_at_ms;
  return {
    id: market.id,
    title: market.title,
    category: market.category,
    status: market.status,
    yesPrice: prices.yes ?? market.yes_price ?? null,
    noPrice: prices.no ?? null,
    volumeUsdt: market.volume_usd ?? null,
    openInterestUsdt: market.open_interest_usd ?? null,
    closesAt: typeof closes === "number" ? new Date(closes).toISOString() : null,
  };
}

/**
 * Normalizes book levels, dropping malformed ones.
 *
 * @param value - The levels from the API
 * @returns The levels with numeric price and size
 */
function levels(value: unknown): PredictAsiaXBookLevel[] {
  return asList(value)
    .filter(level => level.price !== undefined && level.size !== undefined)
    .map(level => ({ price: Number(level.price), size: Number(level.size) }));
}

/**
 * Rounds a price to 4 decimals.
 *
 * @param value - The price
 * @returns The rounded price
 */
function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Checks a limit price against the venue's tick grid.
 *
 * @param price - The price
 * @returns An error message, or undefined when the price is valid
 */
function checkTick(price: number): string | undefined {
  const inner = price >= 0.04 && price <= 0.96;
  const tick = inner ? 0.01 : 0.001;
  const steps = price / tick;
  if (Math.abs(steps - Math.round(steps)) > 1e-9) {
    return `price ${price} is off the tick grid (${tick} steps ${inner ? "between 0.04 and 0.96" : "below 0.04 and above 0.96"})`;
  }
  return undefined;
}

/**
 * Formats an error for the agent.
 *
 * @param what - What was being done
 * @param error - The error
 * @returns The message
 */
function formatError(what: string, error: unknown): string {
  return `Error ${what}: ${error instanceof Error ? error.message : String(error)}`;
}

/**
 * Factory function to create a new PredictAsiaXActionProvider instance.
 *
 * @param config - The configuration options for the PredictAsiaXActionProvider
 * @returns A new instance of PredictAsiaXActionProvider
 */
export const predictAsiaXActionProvider = (config: PredictAsiaXActionProviderConfig = {}) =>
  new PredictAsiaXActionProvider(config);
