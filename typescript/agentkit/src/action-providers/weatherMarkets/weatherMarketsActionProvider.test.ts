import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { EvmWalletProvider, WalletProvider } from "../../wallet-providers";
import { Network } from "../../network";
import {
  WeatherMarketsActionProvider,
  weatherMarketsActionProvider,
} from "./weatherMarketsActionProvider";
import { BASE_USDC_ADDRESS, WEATHER_MARKETS_DEFAULT_PAY_TO } from "./constants";
import { resolveBriefCity, summarizeMarket, usdcToAtomic } from "./utils";

// The action decorator reports usage analytics with fetch; keep it out of the fetch mock.
jest.mock("../../analytics", () => ({
  sendAnalyticsEvent: jest.fn().mockResolvedValue(undefined),
}));

const BASE_URL = "https://weather.example";

const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const londonReport = {
  marketId: "highest-temperature-in-london-on-december-19-2026",
  city: "London",
  date: "2026-12-19",
  title: "Highest temperature in London on December 19?",
  url: "https://polymarket.com/event/highest-temperature-in-london-on-december-19-2026",
  phase: "in_progress",
  settlement: {
    type: "metar",
    station: { id: "EGLC", name: "London City Arpt", timezone: "Europe/London" },
    unit: "C",
    rules: { type: "metar", unit: "C" },
  },
  localDay: { hoursLeft: 3.2, timezone: "Europe/London" },
  observed: {
    maxCelsius: 10,
    maxMarketValue: 10,
    maxAt: "2026-12-19T00:20:00Z",
    lastObservationAgeMinutes: 30,
  },
  brackets: [
    { label: "9°C", yesPrice: 0.0005, status: "dead" },
    { label: "10°C", yesPrice: 0.9925, status: "contains_observed_max" },
    { label: "11°C", yesPrice: 0.006, status: "alive" },
  ],
  deadBrackets: ["9°C"],
  observedBracket: "10°C",
  favourite: { label: "10°C", yesPrice: 0.9925, impliedProbability: 0.9895, isDead: false },
  freshness: { stale: false },
  risks: [{ code: "late_in_day", note: "Less than an hour of the local day is left." }],
};

const tokyoReport = {
  ...londonReport,
  marketId: "highest-temperature-in-tokyo-on-december-20-2026",
  city: "Tokyo",
  date: "2026-12-20",
  localDay: { hoursLeft: 12 },
  risks: [],
};

const paymentRequired = (overrides: Record<string, unknown> = {}, url = `${BASE_URL}/x`) => ({
  x402Version: 2,
  error: "Payment required",
  resource: { url, description: "test", mimeType: "application/json" },
  accepts: [
    {
      scheme: "exact",
      network: "eip155:8453",
      amount: "30000",
      asset: BASE_USDC_ADDRESS,
      payTo: WEATHER_MARKETS_DEFAULT_PAY_TO,
      maxTimeoutSeconds: 300,
      extra: { name: "USD Coin", version: "2" },
      ...overrides,
    },
    {
      scheme: "exact",
      network: "eip155:42220",
      amount: "30000",
      asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
      payTo: WEATHER_MARKETS_DEFAULT_PAY_TO,
      maxTimeoutSeconds: 300,
      extra: { name: "USDC", version: "2" },
    },
  ],
});

const challenge = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 402,
    headers: {
      "content-type": "application/json",
      "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(body)).toString("base64"),
    },
  });

/**
 * Creates an EvmWalletProvider stand-in backed by a real local viem account, so the x402 client
 * really signs the EIP-3009 authorization.
 *
 * @param networkId - Network the wallet reports
 * @returns The wallet provider
 */
function makeEvmWallet(networkId = "base-mainnet"): EvmWalletProvider {
  const account = privateKeyToAccount(generatePrivateKey());
  const wallet = Object.create(EvmWalletProvider.prototype) as EvmWalletProvider;
  Object.assign(wallet, {
    getNetwork: (): Network => ({ protocolFamily: "evm", networkId, chainId: "8453" }),
    getName: () => "test_wallet",
    getAddress: () => account.address,
    toSigner: () => account,
    readContract: jest.fn(),
  });
  return wallet;
}

/**
 * Decodes the payment payload the client sent.
 *
 * @param init - The fetch init of the paid retry
 * @returns The decoded payload
 */
function sentPayment(init: RequestInit | undefined): {
  accepted: { network: string; amount: string; payTo: string; asset: string };
  payload: { authorization: { to: string; value: string } };
} {
  const headers = new Headers(init?.headers);
  const header = headers.get("PAYMENT-SIGNATURE");
  expect(header).toBeTruthy();
  return JSON.parse(Buffer.from(header!, "base64").toString("utf8"));
}

/**
 * Reads the URL a fetch mock was called with.
 *
 * @param call - The mock call arguments
 * @returns The URL
 */
function calledUrl(call: unknown[]): URL {
  const input = call[0];
  if (input instanceof Request) return new URL(input.url);
  return new URL(String(input));
}

describe("WeatherMarketsActionProvider", () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;
  let provider: WeatherMarketsActionProvider;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    provider = weatherMarketsActionProvider({ baseUrl: `${BASE_URL}/` });
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it("supports every network (paid actions check for Base themselves)", () => {
    expect(provider.supportsNetwork({ protocolFamily: "svm", networkId: "solana-mainnet" })).toBe(
      true,
    );
    expect(provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-mainnet" })).toBe(
      true,
    );
  });

  it("exposes the expected actions", () => {
    const names = provider
      .getActions(makeEvmWallet() as WalletProvider)
      .map(a => a.name)
      .sort();
    expect(names).toEqual(
      [
        "get_temperature_market_brief",
        "get_temperature_market_settlement",
        "get_temperature_market_signal",
        "get_temperature_settlement_alerts",
        "get_temperature_settlement_history",
        "get_todays_temperature_markets",
        "get_weather_forecast",
        "list_temperature_market_cities",
      ].map(n => `WeatherMarketsActionProvider_${n}`),
    );
  });

  describe("get_todays_temperature_markets", () => {
    it("returns compact markets sorted by hours left", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ generatedAt: "2026-12-19T20:50:00Z", markets: [tokyoReport, londonReport] }),
      );
      const result = JSON.parse(
        await provider.getTodaysTemperatureMarkets({ maxHoursLeft: null, limit: null }),
      );
      expect(calledUrl(fetchMock.mock.calls[0]).toString()).toBe(`${BASE_URL}/settlement/today`);
      expect(result.success).toBe(true);
      expect(result.total).toBe(2);
      expect(result.markets.map((m: { city: string }) => m.city)).toEqual(["London", "Tokyo"]);
      const london = result.markets[0];
      expect(london.station).toBe("EGLC");
      expect(london.observedMax).toBe(10);
      expect(london.ruledOutBrackets).toEqual(["9°C"]);
      expect(london.liveBrackets).toEqual([
        { label: "10°C", yesPrice: 0.9925, containsObservedMax: true },
        { label: "11°C", yesPrice: 0.006, containsObservedMax: false },
      ]);
      expect(london.risks).toEqual(["Less than an hour of the local day is left."]);
      expect(london).not.toHaveProperty("brackets");
    });

    it("filters by hours left and applies the limit", async () => {
      fetchMock.mockResolvedValue(jsonResponse({ markets: [tokyoReport, londonReport] }));
      const filtered = JSON.parse(
        await provider.getTodaysTemperatureMarkets({ maxHoursLeft: 4, limit: null }),
      );
      expect(filtered.markets.map((m: { city: string }) => m.city)).toEqual(["London"]);

      fetchMock.mockResolvedValue(jsonResponse({ markets: [tokyoReport, londonReport] }));
      const limited = JSON.parse(
        await provider.getTodaysTemperatureMarkets({ maxHoursLeft: null, limit: 1 }),
      );
      expect(limited.total).toBe(2);
      expect(limited.returned).toBe(1);
      expect(limited.markets).toHaveLength(1);
    });

    it("reports HTTP errors with a hint", async () => {
      fetchMock.mockResolvedValue(jsonResponse({ error: "slow down" }, 429));
      const result = JSON.parse(
        await provider.getTodaysTemperatureMarkets({ maxHoursLeft: null, limit: null }),
      );
      expect(result.error).toBe(true);
      expect(result.status).toBe(429);
      expect(result.details).toBe("slow down");
      expect(result.hint).toMatch(/Rate limited/);
    });

    it("reports network errors", async () => {
      fetchMock.mockRejectedValue(new Error("socket hang up"));
      const result = JSON.parse(
        await provider.getTodaysTemperatureMarkets({ maxHoursLeft: null, limit: null }),
      );
      expect(result.error).toBe(true);
      expect(result.details).toBe("socket hang up");
    });
  });

  describe("get_temperature_market_settlement", () => {
    it("requires a city or a market id", async () => {
      const result = JSON.parse(
        await provider.getTemperatureMarketSettlement({ city: " ", date: null, marketId: null }),
      );
      expect(result.error).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("queries by city and date", async () => {
      fetchMock.mockResolvedValue(jsonResponse({ report: londonReport }));
      const result = JSON.parse(
        await provider.getTemperatureMarketSettlement({
          city: "London",
          date: "2026-12-19",
          marketId: null,
        }),
      );
      const url = calledUrl(fetchMock.mock.calls[0]);
      expect(url.pathname).toBe("/settlement");
      expect(url.searchParams.get("city")).toBe("London");
      expect(url.searchParams.get("date")).toBe("2026-12-19");
      expect(result.success).toBe(true);
      expect(result.report.observed.maxMarketValue).toBe(10);
    });

    it("prefers the market id over city and date", async () => {
      fetchMock.mockResolvedValue(jsonResponse({ report: londonReport }));
      await provider.getTemperatureMarketSettlement({
        city: "Paris",
        date: "2026-12-01",
        marketId: londonReport.marketId,
      });
      const url = calledUrl(fetchMock.mock.calls[0]);
      expect(url.searchParams.get("market")).toBe(londonReport.marketId);
      expect(url.searchParams.has("city")).toBe(false);
      expect(url.searchParams.has("date")).toBe(false);
    });

    it("passes the service's error for unknown markets", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ error: 'no Polymarket highest-temperature market for "Nowhere"' }, 404),
      );
      const result = JSON.parse(
        await provider.getTemperatureMarketSettlement({
          city: "Nowhere",
          date: null,
          marketId: null,
        }),
      );
      expect(result.error).toBe(true);
      expect(result.status).toBe(404);
      expect(result.details).toMatch(/Nowhere/);
    });
  });

  it("list_temperature_market_cities returns the cities", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ count: 1, cities: [{ city: "London" }] }));
    const result = JSON.parse(await provider.listTemperatureMarketCities({}));
    expect(calledUrl(fetchMock.mock.calls[0]).pathname).toBe("/settlement/cities");
    expect(result.count).toBe(1);
  });

  describe("get_temperature_settlement_alerts", () => {
    it("passes since and truncates long event lists", async () => {
      const events = Array.from({ length: 60 }, (_, i) => ({ id: String(i) }));
      fetchMock.mockResolvedValue(jsonResponse({ until: "2026-12-19T21:00:00Z", events }));
      const result = JSON.parse(
        await provider.getTemperatureSettlementAlerts({ since: "2026-12-19T20:00:00Z" }),
      );
      const url = calledUrl(fetchMock.mock.calls[0]);
      expect(url.pathname).toBe("/settlement/alerts");
      expect(url.searchParams.get("since")).toBe("2026-12-19T20:00:00Z");
      expect(result.events).toHaveLength(50);
      expect(result.truncated).toBe(true);
      expect(result.until).toBe("2026-12-19T21:00:00Z");
    });

    it("omits since when null", async () => {
      fetchMock.mockResolvedValue(jsonResponse({ events: [] }));
      const result = JSON.parse(await provider.getTemperatureSettlementAlerts({ since: null }));
      expect(calledUrl(fetchMock.mock.calls[0]).search).toBe("");
      expect(result.truncated).toBe(false);
    });
  });

  it("get_temperature_settlement_history passes filters", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ markets: [] }));
    await provider.getTemperatureSettlementHistory({ city: "London", date: "2026-12-18" });
    const url = calledUrl(fetchMock.mock.calls[0]);
    expect(url.pathname).toBe("/settlement/history");
    expect(url.searchParams.get("city")).toBe("London");
    expect(url.searchParams.get("date")).toBe("2026-12-18");
  });

  describe("get_weather_forecast", () => {
    it("requires a city or both coordinates", async () => {
      const result = JSON.parse(
        await provider.getWeatherForecast({ city: null, lat: 6.4, lon: null, unit: null }),
      );
      expect(result.error).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("queries by coordinates and unit", async () => {
      fetchMock.mockResolvedValue(jsonResponse({ todayMax: 29 }));
      const result = JSON.parse(
        await provider.getWeatherForecast({ city: null, lat: 6.45, lon: 3.39, unit: "F" }),
      );
      const url = calledUrl(fetchMock.mock.calls[0]);
      expect(url.pathname).toBe("/weather");
      expect(url.searchParams.get("lat")).toBe("6.45");
      expect(url.searchParams.get("lon")).toBe("3.39");
      expect(url.searchParams.get("unit")).toBe("F");
      expect(result.todayMax).toBe(29);
    });
  });

  describe("paid actions", () => {
    const rootInfo = () =>
      jsonResponse({ marketCities: { NYC: "KLGA", London: "EGLC", LA: "KLAX" } });

    it("pays USDC on Base to the agent and returns the brief", async () => {
      const wallet = makeEvmWallet();
      fetchMock
        .mockResolvedValueOnce(rootInfo())
        .mockResolvedValueOnce(challenge(paymentRequired()))
        .mockImplementationOnce(async () =>
          jsonResponse({ city: "London", forecast: { high: 11 } }, 200, {
            "PAYMENT-RESPONSE": Buffer.from(
              JSON.stringify({ success: true, transaction: "0xabc", network: "eip155:8453" }),
            ).toString("base64"),
          }),
        );

      const result = JSON.parse(
        await provider.getTemperatureMarketBrief(wallet, { city: "london" }),
      );

      expect(result.success).toBe(true);
      expect(result.pricePaidUsdc).toBe(0.03);
      expect(result.data.forecast.high).toBe(11);
      expect(result.payment.transaction).toBe("0xabc");

      const paidCall = fetchMock.mock.calls[2];
      const url = calledUrl(paidCall);
      expect(url.pathname).toBe("/market-brief");
      expect(url.searchParams.get("city")).toBe("London");
      const init = paidCall[0] instanceof Request ? { headers: paidCall[0].headers } : paidCall[1];
      const payment = sentPayment(init);
      expect(payment.accepted.network).toBe("eip155:8453");
      expect(payment.accepted.amount).toBe("30000");
      expect(payment.accepted.asset).toBe(BASE_USDC_ADDRESS);
      expect(payment.payload.authorization.to.toLowerCase()).toBe(
        WEATHER_MARKETS_DEFAULT_PAY_TO.toLowerCase(),
      );
      expect(payment.payload.authorization.value).toBe("30000");
    });

    it("accepts full city names and station ids", async () => {
      expect(resolveBriefCity("New York", { NYC: "KLGA" })).toBe("NYC");
      expect(resolveBriefCity("klga", { NYC: "KLGA" })).toBe("NYC");
      expect(resolveBriefCity("Los Angeles", { LA: "KLAX" })).toBe("LA");
      expect(resolveBriefCity("Amsterdam", { NYC: "KLGA" })).toBeUndefined();
    });

    it("rejects cities without a brief before paying", async () => {
      fetchMock.mockResolvedValueOnce(rootInfo());
      const result = JSON.parse(
        await provider.getTemperatureMarketBrief(makeEvmWallet(), { city: "Amsterdam" }),
      );
      expect(result.error).toBe(true);
      expect(result.details).toMatch(/No market brief for "Amsterdam"/);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("falls back to the built-in city list when GET / fails", async () => {
      fetchMock.mockRejectedValueOnce(new Error("down"));
      const result = JSON.parse(
        await provider.getTemperatureMarketBrief(makeEvmWallet(), { city: "Amsterdam" }),
      );
      expect(result.details).toMatch(/NYC, Chicago/);
    });

    it("refuses to pay a different recipient", async () => {
      fetchMock
        .mockResolvedValueOnce(rootInfo())
        .mockResolvedValueOnce(
          challenge(paymentRequired({ payTo: "0x000000000000000000000000000000000000dEaD" })),
        );
      const result = JSON.parse(
        await provider.getTemperatureMarketBrief(makeEvmWallet(), { city: "NYC" }),
      );
      expect(result.error).toBe(true);
      expect(result.message).toMatch(/Payment was not made/);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("refuses to pay more than the listed price", async () => {
      fetchMock
        .mockResolvedValueOnce(rootInfo())
        .mockResolvedValueOnce(challenge(paymentRequired({ amount: "30001" })));
      const result = JSON.parse(
        await provider.getTemperatureMarketBrief(makeEvmWallet(), { city: "NYC" }),
      );
      expect(result.error).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("refuses when the price is above maxPaymentUsdc, without any request", async () => {
      const capped = weatherMarketsActionProvider({ baseUrl: BASE_URL, maxPaymentUsdc: 0.01 });
      const result = JSON.parse(
        await capped.getTemperatureMarketSignal(makeEvmWallet(), {
          marketId: "highest-temperature-in-nyc-on-december-20-2026",
        }),
      );
      expect(result.error).toBe(true);
      expect(result.message).toMatch(/exceeds the configured limit/);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("requires an EVM wallet on Base mainnet", async () => {
      const sepolia = JSON.parse(
        await provider.getTemperatureMarketSignal(makeEvmWallet("base-sepolia"), {
          marketId: "highest-temperature-in-nyc-on-december-20-2026",
        }),
      );
      expect(sepolia.details).toMatch(/Base mainnet/);

      const notEvm = Object.create(WalletProvider.prototype) as WalletProvider;
      const other = JSON.parse(
        await provider.getTemperatureMarketSignal(notEvm, {
          marketId: "highest-temperature-in-nyc-on-december-20-2026",
        }),
      );
      expect(other.details).toMatch(/EVM wallet/);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("validates the market id before paying", async () => {
      const result = JSON.parse(
        await provider.getTemperatureMarketSignal(makeEvmWallet(), { marketId: "will-it-rain" }),
      );
      expect(result.error).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("trims x402 metadata from a rejected payment", async () => {
      const rejected = { ...paymentRequired({ amount: "20000" }), error: "insufficient_funds" };
      fetchMock
        .mockResolvedValueOnce(challenge(paymentRequired({ amount: "20000" })))
        .mockResolvedValueOnce(challenge(rejected));
      const result = JSON.parse(
        await provider.getTemperatureMarketSignal(makeEvmWallet(), {
          marketId: "highest-temperature-in-nyc-on-december-20-2026",
        }),
      );
      expect(result.status).toBe(402);
      expect(result.details).toEqual({ error: "insufficient_funds" });
      expect(result.hint).toMatch(/not enough USDC/);
    });

    it("reports a failed paid request as not settled", async () => {
      fetchMock
        .mockResolvedValueOnce(challenge(paymentRequired({ amount: "20000" })))
        .mockResolvedValueOnce(jsonResponse({ error: "cannot price market" }, 404));
      const result = JSON.parse(
        await provider.getTemperatureMarketSignal(makeEvmWallet(), {
          marketId: "highest-temperature-in-nyc-on-december-20-2026",
        }),
      );
      expect(calledUrl(fetchMock.mock.calls[0]).pathname).toBe(
        "/signal/highest-temperature-in-nyc-on-december-20-2026",
      );
      expect(result.error).toBe(true);
      expect(result.status).toBe(404);
      expect(result.message).toMatch(/not settled/);
      expect(result.details).toEqual({ error: "cannot price market" });
    });
  });

  describe("utils", () => {
    it("summarizeMarket tolerates missing fields", () => {
      const s = summarizeMarket({ marketId: "m", city: "X", date: "2026-12-20" });
      expect(s.observedMax).toBeNull();
      expect(s.liveBrackets).toEqual([]);
      expect(s.favourite).toBeNull();
      expect(s.stale).toBe(false);
    });

    it("usdcToAtomic converts whole USDC", () => {
      expect(usdcToAtomic(0.05)).toBe(50_000n);
      expect(usdcToAtomic(0.03)).toBe(30_000n);
      expect(usdcToAtomic(1)).toBe(1_000_000n);
    });
  });
});
