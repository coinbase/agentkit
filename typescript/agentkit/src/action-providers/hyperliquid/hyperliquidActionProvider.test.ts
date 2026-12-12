import type { RestClient } from "@siebly/hyperliquid-api";
import { hyperliquidActionProvider } from "./hyperliquidActionProvider";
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

const ADDRESS = "0x1111111111111111111111111111111111111111";

describe("HyperliquidActionProvider", () => {
  const client = {
    getAllMids: jest.fn(),
    getOrderBook: jest.fn(),
    getCandles: jest.fn(),
    getPerpAssetContexts: jest.fn(),
    getFundingHistory: jest.fn(),
    getPerpAccountSummary: jest.fn(),
    getFrontendOpenOrders: jest.fn(),
    getSpotBalances: jest.fn(),
  };
  const provider = hyperliquidActionProvider({ client: client as unknown as RestClient });

  beforeEach(() => {
    jest.resetAllMocks();
  });

  describe("getMids", () => {
    it("returns the requested coins", async () => {
      client.getAllMids.mockResolvedValue({ BTC: "50000", ETH: "2500", SOL: "100" });

      const result = JSON.parse(
        await provider.getMids(GetMidsSchema.parse({ coins: ["btc", "ETH"] })),
      );

      expect(result.success).toBe(true);
      expect(result.total).toBe(3);
      expect(result.returned).toBe(2);
      expect(result.mids).toEqual({ BTC: "50000", ETH: "2500" });
    });

    it("applies the default limit when none is given", async () => {
      client.getAllMids.mockResolvedValue({ BTC: "50000" });

      const result = JSON.parse(await provider.getMids(GetMidsSchema.parse({})));

      expect(result.returned).toBe(1);
    });
  });

  describe("getL2Book", () => {
    it("returns bids, asks and the spread", async () => {
      client.getOrderBook.mockResolvedValue({
        coin: "BTC",
        time: 1,
        levels: [
          [
            { px: "49999", sz: "1", n: 1 },
            { px: "49998", sz: "2", n: 1 },
          ],
          [
            { px: "50001", sz: "1", n: 1 },
            { px: "50002", sz: "2", n: 1 },
          ],
        ],
      });

      const result = JSON.parse(
        await provider.getL2Book(GetL2BookSchema.parse({ coin: "BTC", levels: 1 })),
      );

      expect(client.getOrderBook).toHaveBeenCalledWith({ coin: "BTC", nSigFigs: null });
      expect(result.success).toBe(true);
      expect(result.spread).toBe(2);
      expect(result.bids).toHaveLength(1);
      expect(result.asks).toHaveLength(1);
    });

    it("reports a missing book", async () => {
      client.getOrderBook.mockResolvedValue(null);

      const result = JSON.parse(await provider.getL2Book(GetL2BookSchema.parse({ coin: "NOPE" })));

      expect(result.success).toBe(false);
      expect(result.error).toContain("No order book returned for NOPE");
    });
  });

  describe("getCandles", () => {
    it("returns the newest candles up to the limit", async () => {
      client.getCandles.mockResolvedValue([
        { t: 1, T: 2, o: "1", h: "2", l: "0.5", c: "1.5", v: "10", n: 3 },
        { t: 3, T: 4, o: "1.5", h: "2.5", l: "1", c: "2", v: "12", n: 4 },
      ]);

      const result = JSON.parse(
        await provider.getCandles(GetCandlesSchema.parse({ coin: "BTC", limit: 1 })),
      );

      expect(client.getCandles).toHaveBeenCalledWith(
        expect.objectContaining({ coin: "BTC", interval: "1h" }),
      );
      expect(result.returned).toBe(1);
      expect(result.candles[0]).toMatchObject({ openTime: 3, close: "2" });
    });
  });

  describe("getPerpMetaAndAssetCtxs", () => {
    it("sorts markets by 24h notional volume", async () => {
      client.getPerpAssetContexts.mockResolvedValue([
        {
          universe: [
            { name: "BTC", maxLeverage: 40, szDecimals: 5 },
            { name: "ETH", maxLeverage: 25, szDecimals: 4 },
          ],
        },
        [
          {
            markPx: "1",
            oraclePx: "1",
            midPx: "1",
            funding: "0",
            openInterest: "1",
            dayNtlVlm: "10",
          },
          {
            markPx: "2",
            oraclePx: "2",
            midPx: "2",
            funding: "0",
            openInterest: "2",
            dayNtlVlm: "20",
          },
        ],
      ]);

      const result = JSON.parse(
        await provider.getPerpMetaAndAssetCtxs(GetPerpMetaAndAssetCtxsSchema.parse({})),
      );

      expect(result.totalMarkets).toBe(2);
      expect(result.markets.map((m: { coin: string }) => m.coin)).toEqual(["ETH", "BTC"]);
    });
  });

  describe("getFundingHistory", () => {
    it("returns the newest funding rows", async () => {
      client.getFundingHistory.mockResolvedValue([
        { coin: "BTC", fundingRate: "0.0001", premium: "0", time: 1 },
        { coin: "BTC", fundingRate: "0.0002", premium: "0", time: 2 },
      ]);

      const result = JSON.parse(
        await provider.getFundingHistory(GetFundingHistorySchema.parse({ coin: "BTC", limit: 1 })),
      );

      expect(result.returned).toBe(1);
      expect(result.funding[0].time).toBe(2);
    });
  });

  describe("account reads", () => {
    it("returns the clearinghouse state for an address", async () => {
      client.getPerpAccountSummary.mockResolvedValue({ withdrawable: "5" });

      const result = JSON.parse(
        await provider.getClearinghouseState(
          GetClearinghouseStateSchema.parse({ address: ADDRESS }),
        ),
      );

      expect(client.getPerpAccountSummary).toHaveBeenCalledWith({ user: ADDRESS });
      expect(result.clearinghouseState).toEqual({ withdrawable: "5" });
    });

    it("returns open orders up to the limit", async () => {
      client.getFrontendOpenOrders.mockResolvedValue([{ oid: 1 }, { oid: 2 }, { oid: 3 }]);

      const result = JSON.parse(
        await provider.getOpenOrders(GetOpenOrdersSchema.parse({ address: ADDRESS, limit: 2 })),
      );

      expect(result.total).toBe(3);
      expect(result.returned).toBe(2);
      expect(result.orders).toHaveLength(2);
    });

    it("returns spot balances for an address", async () => {
      client.getSpotBalances.mockResolvedValue({ balances: [{ coin: "USDC", total: "10" }] });

      const result = JSON.parse(
        await provider.getSpotBalances(GetSpotBalancesSchema.parse({ address: ADDRESS })),
      );

      expect(client.getSpotBalances).toHaveBeenCalledWith({ user: ADDRESS });
      expect(result.spotBalances.balances[0].coin).toBe("USDC");
    });
  });

  describe("errors", () => {
    it("returns SDK errors as a failed result", async () => {
      client.getAllMids.mockRejectedValue(new Error("network down"));

      const result = JSON.parse(await provider.getMids(GetMidsSchema.parse({})));

      expect(result.success).toBe(false);
      expect(result.error).toBe("Hyperliquid request failed: network down");
    });

    it("explains rate limits", async () => {
      client.getAllMids.mockRejectedValue({ status: 429 });

      const result = JSON.parse(await provider.getMids(GetMidsSchema.parse({})));

      expect(result.success).toBe(false);
      expect(result.error).toContain("rate limit");
    });
  });

  describe("schemas", () => {
    it("rejects an address that is not 0x plus 40 hex characters", () => {
      expect(GetSpotBalancesSchema.safeParse({ address: "0x123" }).success).toBe(false);
    });

    it("rejects unknown fields", () => {
      expect(GetMidsSchema.safeParse({ unknown: true }).success).toBe(false);
    });
  });

  describe("supportsNetwork", () => {
    it("supports every network", () => {
      expect(provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-sepolia" })).toBe(
        true,
      );
      expect(provider.supportsNetwork({ protocolFamily: "svm", networkId: "solana-devnet" })).toBe(
        true,
      );
    });
  });
});
