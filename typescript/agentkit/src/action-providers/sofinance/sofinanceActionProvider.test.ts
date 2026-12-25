import { SOFINANCE_MCP_HEADERS, SOFINANCE_MCP_URL } from "./constants";
import { sofinanceActionProvider } from "./sofinanceActionProvider";

describe("SoFinanceActionProvider", () => {
  const fetchMock = jest.fn();
  global.fetch = fetchMock;

  const provider = sofinanceActionProvider();

  beforeEach(() => {
    jest.resetAllMocks();
  });

  describe("listBaseStockPools", () => {
    it("should list Base tokenized-stock pools and omit null/undefined filters", async () => {
      const mockPoolsPayload = JSON.stringify({
        network: "base",
        note: "Fees not guaranteed",
        pools: [
          {
            token: "NVDAc",
            quote: "USDC",
            venue: "aerodrome-slipstream",
            tvlUsd: 125000,
          },
        ],
      });

      fetchMock.mockResolvedValue({
        ok: true,
        json: jest.fn().mockResolvedValue({
          jsonrpc: "2.0",
          id: 1,
          result: {
            content: [{ type: "text", text: mockPoolsPayload }],
          },
        }),
      });

      const result = await provider.listBaseStockPools({
        token: "NVDAc",
        minTvlUsd: null,
      });

      expect(JSON.parse(result)).toEqual(JSON.parse(mockPoolsPayload));
      expect(fetchMock).toHaveBeenCalledWith(
        SOFINANCE_MCP_URL,
        expect.objectContaining({
          method: "POST",
          headers: SOFINANCE_MCP_HEADERS,
        }),
      );

      const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body as string);
      expect(sentBody.method).toBe("tools/call");
      expect(sentBody.params).toEqual({
        name: "list_base_stock_pools",
        arguments: { token: "NVDAc" },
      });
    });

    it("should handle HTTP errors gracefully", async () => {
      fetchMock.mockResolvedValue({ ok: false, status: 503 });

      const result = await provider.listBaseStockPools({});
      expect(result).toContain("Error listing Base stock pools from SoFinance");
      expect(result).toContain("503");
    });

    it("should handle JSON-RPC errors gracefully", async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: jest.fn().mockResolvedValue({
          jsonrpc: "2.0",
          id: 1,
          error: { code: -32602, message: "Invalid params" },
        }),
      });

      const result = await provider.listBaseStockPools({});
      expect(result).toContain("MCP error (-32602): Invalid params");
    });
  });

  describe("suggestRange", () => {
    it("should suggest ranges for a Base stock pool with custom bounds", async () => {
      const mockRangePayload = JSON.stringify({
        poolId: "NVDAc",
        window: "30d",
        note: "Fees not guaranteed",
        presets: {
          tight: { coveragePct: 50 },
          standard: { coveragePct: 80 },
          wide: { coveragePct: 95 },
        },
      });

      fetchMock.mockResolvedValue({
        ok: true,
        json: jest.fn().mockResolvedValue({
          jsonrpc: "2.0",
          id: 2,
          result: {
            content: [{ type: "text", text: mockRangePayload }],
          },
        }),
      });

      const result = await provider.suggestRange({
        poolId: "NVDAc",
        window: "30d",
        priceMin: 120,
        priceMax: 150,
      });

      expect(JSON.parse(result)).toEqual(JSON.parse(mockRangePayload));
      const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body as string);
      expect(sentBody.params).toEqual({
        name: "suggest_range",
        arguments: {
          poolId: "NVDAc",
          window: "30d",
          priceMin: 120,
          priceMax: 150,
        },
      });
    });

    it("should handle MCP isError responses gracefully", async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: jest.fn().mockResolvedValue({
          jsonrpc: "2.0",
          id: 3,
          result: {
            isError: true,
            content: [{ type: "text", text: "Pool not found" }],
          },
        }),
      });

      const result = await provider.suggestRange({ poolId: "UNKNOWN" });
      expect(result).toContain("Error suggesting range from SoFinance");
      expect(result).toContain("Pool not found");
    });

    it("should handle network failures", async () => {
      fetchMock.mockRejectedValue(new Error("Network error"));

      const result = await provider.suggestRange({ poolId: "NVDAc" });
      expect(result).toContain("Error suggesting range from SoFinance");
      expect(result).toContain("Network error");
    });
  });

  describe("supportsNetwork", () => {
    it("should return true for read-only HTTP queries", () => {
      expect(provider.supportsNetwork()).toBe(true);
    });
  });
});
