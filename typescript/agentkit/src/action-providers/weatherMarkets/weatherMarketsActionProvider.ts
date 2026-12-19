import { z } from "zod";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { EvmWalletProvider, WalletProvider } from "../../wallet-providers";
import {
  GetTemperatureMarketBriefSchema,
  GetTemperatureMarketSettlementSchema,
  GetTemperatureMarketSignalSchema,
  GetTemperatureSettlementAlertsSchema,
  GetTemperatureSettlementHistorySchema,
  GetTodaysTemperatureMarketsSchema,
  GetWeatherForecastSchema,
  ListTemperatureMarketCitiesSchema,
  WeatherMarketsConfig,
} from "./schemas";
import {
  BASE_MAINNET_CAIP2,
  BASE_USDC_ADDRESS,
  DEFAULT_MAX_PAYMENT_USDC,
  FALLBACK_MARKET_BRIEF_CITIES,
  MARKET_ID_PATTERN,
  MAX_ALERT_EVENTS,
  PAID_ROUTE_PRICES,
  REQUEST_TIMEOUT_MS,
  WEATHER_MARKETS_DEFAULT_BASE_URL,
  WEATHER_MARKETS_DEFAULT_PAY_TO,
} from "./constants";
import { decodePaymentResponse, resolveBriefCity, summarizeMarket, usdcToAtomic } from "./utils";

/** Result of a GET against the API. */
interface ApiResult {
  ok: boolean;
  status: number;
  data: unknown;
  headers?: Headers;
}

/**
 * WeatherMarketsActionProvider gives agents the x402 Weather Agent's data on Polymarket
 * "highest temperature" markets: free settlement facts (observed max so far from the settlement
 * station, brackets already ruled out, hours left, station rules), resolved-market history,
 * a free two-day forecast for any city, and two paid routes paid over x402 in USDC on Base.
 */
export class WeatherMarketsActionProvider extends ActionProvider<WalletProvider> {
  private readonly baseUrl: string;
  private readonly maxPaymentUsdc: number;
  private readonly payTo: string;
  private briefCities: Record<string, string> | null = null;

  /**
   * Creates a new WeatherMarketsActionProvider.
   *
   * @param config - Optional base URL, per-payment cap and recipient
   */
  constructor(config: WeatherMarketsConfig = {}) {
    super("weather_markets", []);
    const baseUrl =
      config.baseUrl ?? process.env.WEATHER_MARKETS_BASE_URL ?? WEATHER_MARKETS_DEFAULT_BASE_URL;
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    const envCap = process.env.WEATHER_MARKETS_MAX_PAYMENT_USDC;
    this.maxPaymentUsdc =
      config.maxPaymentUsdc ??
      (envCap !== undefined ? parseFloat(envCap) : DEFAULT_MAX_PAYMENT_USDC);
    this.payTo = config.payTo ?? WEATHER_MARKETS_DEFAULT_PAY_TO;
  }

  /**
   * Lists today's markets with compact settlement facts.
   *
   * @param args - Optional hours-left filter and limit
   * @returns JSON string with the markets
   */
  @CreateAction({
    name: "get_todays_temperature_markets",
    description: `
Lists today's Polymarket "highest temperature in <city>" markets (about 50 cities) with settlement facts read from each market's own settlement station. Free, no payment.

For each market it returns: marketId (Polymarket event slug), city, date, station (ICAO id), unit, hoursLeft in the station's local day, observedMax so far in the market's unit (rounded the way the rules round), observedBracket (the bracket the max so far falls in), ruledOutBrackets (brackets that can no longer win because the observed max is already above them), liveBrackets with YES prices, the market favourite, stale (true when the station has stopped reporting) and risks (e.g. rounding edge, provisional source).

Use it to find markets that are nearly decided (few hours left) or whose prices still give weight to brackets that are already ruled out. Markets are sorted by hoursLeft, fewest first. For full detail on one market, use get_temperature_market_settlement.

Observations are provisional and markets resolve on their own rules; this is information, not financial advice.`,
    schema: GetTodaysTemperatureMarketsSchema,
  })
  async getTodaysTemperatureMarkets(
    args: z.infer<typeof GetTodaysTemperatureMarketsSchema>,
  ): Promise<string> {
    try {
      const res = await this.getJson("/settlement/today");
      if (!res.ok) return this.httpError("Failed to get today's temperature markets", res);
      const body = res.data as { markets?: unknown[]; generatedAt?: string };
      let markets = (Array.isArray(body?.markets) ? body.markets : []).map(summarizeMarket);
      const maxHoursLeft = args.maxHoursLeft ?? null;
      if (maxHoursLeft !== null) {
        markets = markets.filter(m => m.hoursLeft !== null && m.hoursLeft <= maxHoursLeft);
      }
      markets.sort((a, b) => (a.hoursLeft ?? Infinity) - (b.hoursLeft ?? Infinity));
      const total = markets.length;
      const limit = args.limit ?? 20;
      return JSON.stringify(
        {
          success: true,
          generatedAt: body?.generatedAt ?? null,
          total,
          returned: Math.min(total, limit),
          markets: markets.slice(0, limit),
          disclaimer:
            "Informational only, not financial advice. Not affiliated with Polymarket. Observations are provisional; each market resolves on its own rules and resolution source.",
        },
        null,
        2,
      );
    } catch (error) {
      return this.caughtError("Failed to get today's temperature markets", error);
    }
  }

  /**
   * Gets the full settlement report for one market.
   *
   * @param args - City (or station id) and optional date, or a market id
   * @returns JSON string with the settlement report
   */
  @CreateAction({
    name: "get_temperature_market_settlement",
    description: `
Gets the full settlement status of one Polymarket "highest temperature" market. Free, no payment.

Give either a city (e.g. "London", "NYC", "Hong Kong", or the station ICAO id like "EGLC") with an optional date (YYYY-MM-DD, station local time; defaults to the station's today), or a marketId (Polymarket event slug).

Returns the settlement station and its exact rules (which reports count, rounding, unit conversion), the resolution source URL, the station's local day and hours left, the observed max so far with time and precision, every bracket with its YES price, bid/ask and status ("dead" = ruled out, "contains_observed_max", "alive"), the favourite, data freshness, and risks.

Use list_temperature_market_cities to see which cities have markets. Information only, not financial advice.`,
    schema: GetTemperatureMarketSettlementSchema,
  })
  async getTemperatureMarketSettlement(
    args: z.infer<typeof GetTemperatureMarketSettlementSchema>,
  ): Promise<string> {
    const city = args.city?.trim() || null;
    const marketId = args.marketId?.trim() || null;
    if (!city && !marketId) {
      return this.inputError("Provide a city (or station ICAO id) or a marketId.");
    }
    try {
      const query: Record<string, string> = {};
      if (marketId) query.market = marketId;
      else if (city) query.city = city;
      if (args.date && !marketId) query.date = args.date;
      const res = await this.getJson("/settlement", query);
      if (!res.ok) return this.httpError("Failed to get the market's settlement status", res);
      return JSON.stringify({ success: true, ...(res.data as object) }, null, 2);
    } catch (error) {
      return this.caughtError("Failed to get the market's settlement status", error);
    }
  }

  /**
   * Lists cities with an active market.
   *
   * @param _args - No parameters
   * @returns JSON string with the cities
   */
  @CreateAction({
    name: "list_temperature_market_cities",
    description: `
Lists every city with an active Polymarket "highest temperature" market: city name, slug, settlement station ICAO id, settlement type (METAR or Hong Kong Observatory), unit (°C or °F), station timezone and the market dates currently listed. Free, no payment.`,
    schema: ListTemperatureMarketCitiesSchema,
  })
  async listTemperatureMarketCities(
    _args: z.infer<typeof ListTemperatureMarketCitiesSchema>,
  ): Promise<string> {
    try {
      const res = await this.getJson("/settlement/cities");
      if (!res.ok) return this.httpError("Failed to list temperature market cities", res);
      return JSON.stringify({ success: true, ...(res.data as object) }, null, 2);
    } catch (error) {
      return this.caughtError("Failed to list temperature market cities", error);
    }
  }

  /**
   * Gets settlement alerts since a time.
   *
   * @param args - Optional start time
   * @returns JSON string with the alerts
   */
  @CreateAction({
    name: "get_temperature_settlement_alerts",
    description: `
Gets settlement alerts for today's Polymarket "highest temperature" markets since a time (default: the last hour). Free, no payment.

Alert types: a bracket newly ruled out by the observed max (including when the favourite is ruled out), an observed max within 0.1 °C of a rounding boundary, a stale or missing station report, and under an hour of the local day left.

To poll without gaps, pass the "until" value of the previous call as "since". At most ${MAX_ALERT_EVENTS} events are returned; "truncated" says when there were more.`,
    schema: GetTemperatureSettlementAlertsSchema,
  })
  async getTemperatureSettlementAlerts(
    args: z.infer<typeof GetTemperatureSettlementAlertsSchema>,
  ): Promise<string> {
    try {
      const res = await this.getJson("/settlement/alerts", args.since ? { since: args.since } : {});
      if (!res.ok) return this.httpError("Failed to get settlement alerts", res);
      const body = res.data as { events?: unknown[] } & Record<string, unknown>;
      const events = Array.isArray(body?.events) ? body.events : [];
      return JSON.stringify(
        {
          success: true,
          ...body,
          events: events.slice(0, MAX_ALERT_EVENTS),
          truncated: events.length > MAX_ALERT_EVENTS,
        },
        null,
        2,
      );
    } catch (error) {
      return this.caughtError("Failed to get settlement alerts", error);
    }
  }

  /**
   * Gets the archive of resolved markets.
   *
   * @param args - Optional city and date filters
   * @returns JSON string with the archive
   */
  @CreateAction({
    name: "get_temperature_settlement_history",
    description: `
Gets the archive of resolved Polymarket "highest temperature" markets: the bracket each market resolved to, the settlement station's observed max for that local day, and whether the two agree. Free, no payment.

Filters: city only = that city's recent markets; date only (YYYY-MM-DD) = every market that day; both = one market; neither = an index of dates and cities with agree/disagree counts.

Useful to check how a station's reports map to resolutions before relying on settlement facts.`,
    schema: GetTemperatureSettlementHistorySchema,
  })
  async getTemperatureSettlementHistory(
    args: z.infer<typeof GetTemperatureSettlementHistorySchema>,
  ): Promise<string> {
    try {
      const query: Record<string, string> = {};
      if (args.city?.trim()) query.city = args.city.trim();
      if (args.date) query.date = args.date;
      const res = await this.getJson("/settlement/history", query);
      if (!res.ok) return this.httpError("Failed to get settlement history", res);
      return JSON.stringify({ success: true, ...(res.data as object) }, null, 2);
    } catch (error) {
      return this.caughtError("Failed to get settlement history", error);
    }
  }

  /**
   * Gets a free two-day forecast.
   *
   * @param args - City or coordinates, and unit
   * @returns JSON string with the forecast
   */
  @CreateAction({
    name: "get_weather_forecast",
    description: `
Gets a two-day weather forecast for any city worldwide or for lat/lon: current temperature, today's and tomorrow's max/min, and precipitation. Free, no payment (rate limited to 30 requests a minute). Data from MET Norway.

Give a city (e.g. "Lagos", or "Paris, FR" to disambiguate) or both lat and lon. Unit "C" or "F" is optional.

This is a general forecast for the city, not the settlement station's observations; for temperature markets use get_temperature_market_settlement.`,
    schema: GetWeatherForecastSchema,
  })
  async getWeatherForecast(args: z.infer<typeof GetWeatherForecastSchema>): Promise<string> {
    const city = args.city?.trim() || null;
    const hasCoords = args.lat !== null && args.lon !== null;
    if (!city && !hasCoords) {
      return this.inputError("Provide a city, or both lat and lon.");
    }
    try {
      const query: Record<string, string> = {};
      if (city) query.city = city;
      else {
        query.lat = String(args.lat);
        query.lon = String(args.lon);
      }
      if (args.unit) query.unit = args.unit;
      const res = await this.getJson("/weather", query);
      if (!res.ok) return this.httpError("Failed to get the weather forecast", res);
      return JSON.stringify({ success: true, ...(res.data as object) }, null, 2);
    } catch (error) {
      return this.caughtError("Failed to get the weather forecast", error);
    }
  }

  /**
   * Buys a market brief over x402.
   *
   * @param walletProvider - EVM wallet on Base mainnet that pays
   * @param args - The city
   * @returns JSON string with the brief and the payment receipt
   */
  @CreateAction({
    name: "get_temperature_market_brief",
    description: `
PAID: costs $0.03 USDC on Base, paid automatically from the agent's wallet via x402. Only call it when the user wants this brief; the free actions above cover settlement facts.

Returns a temperature-market brief for today's Polymarket "highest temperature" market in one of these cities: NYC, Chicago, Miami, Houston, LA, SF, Denver, Seattle, Atlanta, London, Toronto, Paris, Tokyo, Istanbul. It combines a forecast for the settlement station's exact location with the market's brackets and prices and the station's observations so far.

Requires an EVM wallet on Base mainnet holding USDC. The payment is only settled if the brief is delivered.`,
    schema: GetTemperatureMarketBriefSchema,
  })
  async getTemperatureMarketBrief(
    walletProvider: WalletProvider,
    args: z.infer<typeof GetTemperatureMarketBriefSchema>,
  ): Promise<string> {
    try {
      const cities = await this.getBriefCities();
      const city = resolveBriefCity(args.city, cities);
      if (!city) {
        return this.inputError(
          `No market brief for "${args.city}". Cities with a brief: ${Object.keys(cities).join(", ")}. For other cities use get_temperature_market_settlement (free).`,
        );
      }
      return await this.paidGet(
        walletProvider,
        "/market-brief",
        { city },
        PAID_ROUTE_PRICES.marketBrief,
      );
    } catch (error) {
      return this.caughtError("Failed to get the market brief", error);
    }
  }

  /**
   * Buys the model-vs-market signal for one market over x402.
   *
   * @param walletProvider - EVM wallet on Base mainnet that pays
   * @param args - The market id
   * @returns JSON string with the signal and the payment receipt
   */
  @CreateAction({
    name: "get_temperature_market_signal",
    description: `
PAID: costs $0.02 USDC on Base, paid automatically from the agent's wallet via x402. Only call it when the user explicitly asks for the model's probabilities.

Returns the weather model's probability for each bracket of one active Polymarket "highest temperature" market next to the market's implied probability and their difference. Only markets in NYC, Chicago, Miami, Houston, LA, SF, Denver, Seattle, Atlanta, London, Toronto, Paris, Tokyo and Istanbul are covered. marketId is the Polymarket event slug, e.g. "highest-temperature-in-nyc-on-december-20-2026".

EXPERIMENTAL: on the public scoreboard the market's prices have been more accurate than this model (lower Brier score) so far. Do not present it as an edge; the free settlement facts are the stronger information. Not financial advice.`,
    schema: GetTemperatureMarketSignalSchema,
  })
  async getTemperatureMarketSignal(
    walletProvider: WalletProvider,
    args: z.infer<typeof GetTemperatureMarketSignalSchema>,
  ): Promise<string> {
    const marketId = args.marketId.trim().toLowerCase();
    if (!MARKET_ID_PATTERN.test(marketId)) {
      return this.inputError(
        `"${args.marketId}" is not a Polymarket highest-temperature event slug (expected e.g. "highest-temperature-in-nyc-on-december-20-2026").`,
      );
    }
    try {
      return await this.paidGet(
        walletProvider,
        `/signal/${encodeURIComponent(marketId)}`,
        {},
        PAID_ROUTE_PRICES.signal,
      );
    } catch (error) {
      return this.caughtError("Failed to get the market signal", error);
    }
  }

  /**
   * Free actions work on any network; paid actions check for Base mainnet themselves.
   *
   * @param _network - The network to check
   * @returns Always true
   */
  supportsNetwork = (_network: Network) => true;

  /**
   * Builds a URL on the configured base.
   *
   * @param path - Route path
   * @param query - Query parameters
   * @returns The full URL
   */
  private buildUrl(path: string, query: Record<string, string> = {}): string {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    return url.toString();
  }

  /**
   * GETs a free route and parses the response.
   *
   * @param path - Route path
   * @param query - Query parameters
   * @returns Status and parsed body
   */
  private async getJson(path: string, query: Record<string, string> = {}): Promise<ApiResult> {
    const response = await fetch(this.buildUrl(path, query), {
      headers: { Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return {
      ok: response.ok,
      status: response.status,
      data: await this.parse(response),
      headers: response.headers,
    };
  }

  /**
   * Pays for and GETs a paid route over x402 (USDC on Base), refusing any payment requirement
   * that is not USDC on Base to the configured recipient for at most the listed price and the
   * configured cap.
   *
   * @param walletProvider - The paying wallet
   * @param path - Route path
   * @param query - Query parameters
   * @param listedPrice - The route's listed price in atomic USDC
   * @returns JSON string with the result
   */
  private async paidGet(
    walletProvider: WalletProvider,
    path: string,
    query: Record<string, string>,
    listedPrice: bigint,
  ): Promise<string> {
    if (!(walletProvider instanceof EvmWalletProvider)) {
      return this.inputError(
        "Paid actions need an EVM wallet provider on Base mainnet holding USDC.",
      );
    }
    const networkId = walletProvider.getNetwork().networkId;
    if (networkId !== "base-mainnet") {
      return this.inputError(
        `Paid actions pay in USDC on Base mainnet, but the wallet is on ${networkId ?? "an unknown network"}. The free actions work on any network.`,
      );
    }
    if (!Number.isFinite(this.maxPaymentUsdc) || this.maxPaymentUsdc < 0) {
      return this.inputError(
        `Invalid maxPaymentUsdc "${this.maxPaymentUsdc}": must be a non-negative number.`,
      );
    }
    const cap = usdcToAtomic(this.maxPaymentUsdc);
    if (listedPrice > cap) {
      return JSON.stringify(
        {
          error: true,
          message: "Payment exceeds the configured limit",
          details: `This action costs ${Number(listedPrice) / 1e6} USDC; the limit is ${this.maxPaymentUsdc} USDC (maxPaymentUsdc / WEATHER_MARKETS_MAX_PAYMENT_USDC).`,
        },
        null,
        2,
      );
    }

    const limit = listedPrice < cap ? listedPrice : cap;
    const payTo = this.payTo.toLowerCase();
    const usdc = BASE_USDC_ADDRESS.toLowerCase();
    let offered = false;

    const client = new x402Client();
    client.setSpendControls({ maxAmountPerPayment: `$${this.maxPaymentUsdc}` });
    client.registerPolicy((_version, requirements) => {
      if (requirements.length > 0) offered = true;
      return requirements.filter(r => {
        const amount = (r as { amount?: string }).amount ?? "";
        return (
          r.network === BASE_MAINNET_CAIP2 &&
          r.scheme === "exact" &&
          String(r.asset).toLowerCase() === usdc &&
          String(r.payTo).toLowerCase() === payTo &&
          /^\d+$/.test(amount) &&
          BigInt(amount) <= limit
        );
      });
    });
    const account = walletProvider.toSigner();
    registerExactEvmScheme(client, {
      signer: {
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
      },
    });

    const noRedirectFetch: typeof fetch = (input, init) =>
      fetch(input, { ...init, redirect: "manual" });
    const fetchWithPayment = wrapFetchWithPayment(noRedirectFetch, client);
    const url = this.buildUrl(path, query);

    let response: Response;
    try {
      response = await fetchWithPayment(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return JSON.stringify(
        {
          error: true,
          message: offered
            ? "Payment was not made: no acceptable payment option (USDC on Base to the expected recipient within the price limit), or the wallet could not sign it"
            : "Paid request failed",
          details: message,
          url,
        },
        null,
        2,
      );
    }

    const data = await this.parse(response);
    const paymentResponse = decodePaymentResponse(
      response.headers.get("payment-response") ?? response.headers.get("x-payment-response"),
    );
    if (response.status !== 200) {
      return JSON.stringify(
        {
          error: true,
          message: `Request failed with status ${response.status}. The payment was not settled.`,
          url,
          status: response.status,
          details: this.errorDetails(data),
          hint:
            response.status === 402
              ? "The payment was rejected (for example, not enough USDC on Base in the wallet)."
              : undefined,
        },
        null,
        2,
      );
    }
    return JSON.stringify(
      {
        success: true,
        url,
        pricePaidUsdc: Number(listedPrice) / 1e6,
        payment: paymentResponse,
        data,
      },
      null,
      2,
    );
  }

  /**
   * Reads the cities with a paid market brief from `GET /`, falling back to a built-in list.
   *
   * @returns Map of city key to station ICAO id
   */
  private async getBriefCities(): Promise<Record<string, string>> {
    if (this.briefCities) return this.briefCities;
    try {
      const res = await this.getJson("/");
      const map = (res.data as { marketCities?: unknown })?.marketCities;
      if (res.ok && map && typeof map === "object" && Object.keys(map).length > 0) {
        this.briefCities = Object.fromEntries(
          Object.entries(map as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
        );
        return this.briefCities;
      }
    } catch {
      // fall through to the built-in list
    }
    return FALLBACK_MARKET_BRIEF_CITIES;
  }

  /**
   * Parses a response body as JSON when possible.
   *
   * @param response - The fetch response
   * @returns Parsed JSON or text
   */
  private async parse(response: Response): Promise<unknown> {
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      return text.slice(0, 1000);
    }
  }

  /**
   * Keeps the useful part of an error body: drops x402 payment metadata (accepts, resource,
   * extensions) that is large and not useful to an agent.
   *
   * @param data - Parsed error body
   * @returns The trimmed details
   */
  private errorDetails(data: unknown): unknown {
    if (!data || typeof data !== "object") return data;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { accepts, resource, extensions, x402Version, disclaimer, ...rest } = data as Record<
      string,
      unknown
    >;
    return rest;
  }

  /**
   * Formats an HTTP error result.
   *
   * @param message - What failed
   * @param res - The API result
   * @returns JSON string
   */
  private httpError(message: string, res: ApiResult): string {
    const data = res.data as { error?: unknown } | string | null;
    const details =
      data && typeof data === "object" && "error" in data ? String(data.error) : undefined;
    const hint =
      res.status === 429
        ? "Rate limited; wait a minute before retrying."
        : res.status >= 500
          ? "The service had an upstream problem; retry shortly."
          : undefined;
    return JSON.stringify(
      { error: true, message, status: res.status, details: details ?? data, hint },
      null,
      2,
    );
  }

  /**
   * Formats an invalid-input result.
   *
   * @param details - What is wrong
   * @returns JSON string
   */
  private inputError(details: string): string {
    return JSON.stringify({ error: true, message: "Invalid input", details }, null, 2);
  }

  /**
   * Formats a thrown error.
   *
   * @param message - What failed
   * @param error - The thrown value
   * @returns JSON string
   */
  private caughtError(message: string, error: unknown): string {
    const details = error instanceof Error ? error.message : String(error);
    return JSON.stringify({ error: true, message, details }, null, 2);
  }
}

export const weatherMarketsActionProvider = (config?: WeatherMarketsConfig) =>
  new WeatherMarketsActionProvider(config);
