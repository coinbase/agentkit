import { createHmac } from "crypto";
import {
  predictAsiaXActionProvider,
  PredictAsiaXActionProvider,
} from "./predictasiaxActionProvider";
import { API_KEY_MISSING_ERROR } from "./constants";

const MARKET = {
  id: "btc-200000-hit-2026",
  title: "Will Bitcoin reach $200,000 by end of 2026?",
  category: "Crypto",
  question: "Will Bitcoin reach $200,000 by end of 2026?",
  prices: { yes: 0.0687, no: 0.9313 },
  volume_usd: "14702.511",
  open_interest_usd: "2852.73",
  status: "open",
  closes_at_ms: 1798761599000,
};

/**
 * Builds a fetch response.
 *
 * @param body - The JSON body
 * @param status - The HTTP status
 * @returns The response
 */
function reply(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as Response;
}

describe("PredictAsiaXActionProvider", () => {
  let provider: PredictAsiaXActionProvider;
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    delete process.env.PAX_API_KEY;
    delete process.env.PAX_API_KEY_ID;
    delete process.env.PAX_API_URL;
    provider = predictAsiaXActionProvider();
    fetchMock = jest.spyOn(global, "fetch");
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("supports every network", () => {
    expect(provider.supportsNetwork({ protocolFamily: "evm" })).toBe(true);
    expect(provider.supportsNetwork({ protocolFamily: "svm" })).toBe(true);
  });

  describe("searchMarkets", () => {
    it("queries the markets endpoint and summarizes the rows", async () => {
      fetchMock.mockResolvedValue(
        reply({ ok: true, data: { markets: [MARKET], page: { next_cursor: null } } }),
      );
      const result = JSON.parse(
        await provider.searchMarkets({ query: "bitcoin", category: undefined, limit: 5 }),
      );
      const [url, options] = fetchMock.mock.calls[0];
      expect(url).toBe("https://api.predictasiax.com/v1/markets?limit=5&q=bitcoin");
      expect(options.method).toBe("GET");
      expect(options.headers.Authorization).toBeUndefined();
      expect(result.count).toBe(1);
      expect(result.markets[0]).toEqual({
        id: "btc-200000-hit-2026",
        title: MARKET.title,
        category: "Crypto",
        status: "open",
        yesPrice: 0.0687,
        noPrice: 0.9313,
        volumeUsdt: "14702.511",
        openInterestUsdt: "2852.73",
        closesAt: "2026-12-31T23:59:59.000Z",
      });
    });

    it("returns the API error code", async () => {
      fetchMock.mockResolvedValue(
        reply({ error: { code: "RATE_LIMITED", message: "slow down" } }, 429),
      );
      const result = await provider.searchMarkets({
        query: undefined,
        category: undefined,
        limit: 10,
      });
      expect(result).toBe("Error searching markets: HTTP 429 RATE_LIMITED: slow down");
    });
  });

  describe("listEvents", () => {
    it("lists events with their leading markets", async () => {
      fetchMock.mockResolvedValue(
        reply({
          data: {
            events: [
              {
                id: "us-iran-meeting-location",
                title: "Where will the next US-Iran meeting take place?",
                category: "Politics",
                status: "active",
                total_volume: "99084.5134",
                top_markets: [
                  { id: "us-iran-switzerland", title: "Switzerland", yes_price: "0.55" },
                ],
              },
            ],
          },
        }),
      );
      const result = JSON.parse(await provider.listEvents({ limit: 3 }));
      expect(fetchMock.mock.calls[0][0]).toBe("https://api.predictasiax.com/v1/events?limit=3");
      expect(result.events[0].markets).toEqual([
        { id: "us-iran-switzerland", title: "Switzerland", yesPrice: "0.55" },
      ]);
    });
  });

  describe("getMarket", () => {
    it("returns the market with its question", async () => {
      fetchMock.mockResolvedValue(reply({ ok: true, data: { market: MARKET } }));
      const result = JSON.parse(await provider.getMarket({ marketId: "btc-200000-hit-2026" }));
      expect(fetchMock.mock.calls[0][0]).toBe(
        "https://api.predictasiax.com/v1/markets/btc-200000-hit-2026",
      );
      expect(result.question).toBe(MARKET.question);
      expect(result.yesPrice).toBe(0.0687);
    });
  });

  describe("getOrderBook", () => {
    it("returns the YES book and its NO mirror", async () => {
      fetchMock.mockResolvedValue(
        reply({
          data: {
            bids: [{ price: "0.9", size: 83 }],
            asks: [{ price: "0.94", size: 79 }],
            mid: "0.92",
          },
        }),
      );
      const result = JSON.parse(await provider.getOrderBook({ marketId: "m1" }));
      expect(fetchMock.mock.calls[0][0]).toBe(
        "https://api.predictasiax.com/v1/markets/m1/orderbook",
      );
      expect(result.yes).toEqual({
        bids: [{ price: 0.9, size: 83 }],
        asks: [{ price: 0.94, size: 79 }],
      });
      expect(result.no).toEqual({
        bids: [{ price: 0.06, size: 79 }],
        asks: [{ price: 0.1, size: 83 }],
      });
      expect(result.mid).toBe("0.92");
    });
  });

  describe("getPriceHistory", () => {
    it("summarizes the probability history", async () => {
      fetchMock.mockResolvedValue(
        reply([
          { probability: 0.08, time: 2000 },
          { probability: 0.0687, time: 1000 },
          { probability: 0.1, time: 3000 },
        ]),
      );
      const result = JSON.parse(await provider.getPriceHistory({ marketId: "m1", range: "6h" }));
      expect(fetchMock.mock.calls[0][0]).toBe(
        "https://api.predictasiax.com/v1/markets/m1/price-history?range=6h",
      );
      expect(result).toMatchObject({ first: 0.0687, last: 0.1, high: 0.1, low: 0.0687 });
      expect(result.points).toHaveLength(3);
    });
  });

  describe("private actions", () => {
    it("explains how to configure a key when none is set", async () => {
      const result = await provider.getBalance({});
      expect(result).toBe(`Error fetching the balance: ${API_KEY_MISSING_ERROR}`);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("sends the secret as a bearer token without a key id", async () => {
      process.env.PAX_API_KEY = "sk_test_secret";
      const keyed = predictAsiaXActionProvider();
      fetchMock.mockResolvedValue(
        reply({ data: { balances: [{ asset: "USDT", free: 12.5, reserved: 2, total: "14.5" }] } }),
      );
      const result = JSON.parse(await keyed.getBalance({}));
      const [url, options] = fetchMock.mock.calls[0];
      expect(url).toBe("https://api.predictasiax.com/v1/balance");
      expect(options.headers.Authorization).toBe("Bearer sk_test_secret");
      expect(result.balances[0]).toEqual({ asset: "USDT", free: 12.5, reserved: 2, total: "14.5" });
    });

    it("signs with HMAC-SHA256 when a key id is set", async () => {
      const keyed = predictAsiaXActionProvider({ apiKey: "sk_test_secret", apiKeyId: "api_test" });
      fetchMock.mockResolvedValue(
        reply({
          ok: true,
          data: {
            ok: true,
            status: "PARTIAL",
            order_id: "ord-1",
            resting_size: 4,
            fills: [{ size: 6, price: 0.29 }],
          },
        }),
      );
      const result = JSON.parse(
        await keyed.placeLimitOrder({
          marketId: "m1",
          outcome: "yes",
          side: "buy",
          size: 10,
          price: 0.29,
          postOnly: false,
        }),
      );
      const [url, options] = fetchMock.mock.calls[0];
      expect(url).toBe("https://api.predictasiax.com/v1/orders");
      expect(options.method).toBe("POST");
      const body = JSON.parse(options.body);
      expect(body).toMatchObject({
        market_id: "m1",
        side: "yes",
        action: "buy",
        order_type: "limit",
        size: "10",
        price: "0.29",
      });
      const headers = options.headers;
      expect(headers["PAX-ADDRESS"]).toBe("api_test");
      expect(headers["Idempotency-Key"]).toMatch(/^agentkit-/);
      const canonical = [
        headers["PAX-TIMESTAMP"],
        headers["PAX-NONCE"],
        "POST",
        "/v1/orders",
        options.body,
      ].join("\n");
      const expected = createHmac("sha256", "sk_test_secret").update(canonical).digest("base64");
      expect(headers["PAX-SIGNATURE"]).toBe(expected);
      expect(headers.Authorization).toBeUndefined();
      expect(result).toMatchObject({ orderId: "ord-1", status: "PARTIAL", restingSize: 4 });
      expect(result.fills).toEqual([{ size: 6, price: 0.29 }]);
    });

    it("rejects a price off the tick grid before calling the API", async () => {
      const keyed = predictAsiaXActionProvider({ apiKey: "sk_test_secret" });
      const result = await keyed.placeLimitOrder({
        marketId: "m1",
        outcome: "no",
        side: "buy",
        size: 1,
        price: 0.555,
        postOnly: true,
      });
      expect(result).toContain("off the tick grid");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("lists positions", async () => {
      const keyed = predictAsiaXActionProvider({ apiKey: "sk_test_secret" });
      fetchMock.mockResolvedValue(
        reply({
          data: {
            positions: [{ market_id: "m1", side: "YES", lots: 10, avg_price: 0.28, notional: 2.8 }],
          },
        }),
      );
      const result = JSON.parse(await keyed.getPositions({}));
      expect(result.positions[0]).toEqual({
        marketId: "m1",
        outcome: "YES",
        shares: 10,
        averagePrice: 0.28,
        notional: 2.8,
      });
    });

    it("cancels an order", async () => {
      const keyed = predictAsiaXActionProvider({ apiKey: "sk_test_secret" });
      fetchMock.mockResolvedValue(
        reply({ data: { order_id: "ord-1", cancelled: true, current_status: "cancelled" } }),
      );
      const result = await keyed.cancelOrder({ orderId: "ord-1" });
      const [url, options] = fetchMock.mock.calls[0];
      expect(url).toBe("https://api.predictasiax.com/v1/orders/ord-1");
      expect(options.method).toBe("DELETE");
      expect(result).toBe("Order ord-1 cancelled.");
    });
  });
});
