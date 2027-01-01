import { toolvouchActionProvider, ToolVouchActionProvider } from "./toolvouchActionProvider";
import { CheckTokenSchema, FindToolsSchema, RouteTaskSchema } from "./schemas";
import { EvmWalletProvider } from "../../wallet-providers";

const mockWalletProvider = {
  toSigner: jest.fn().mockReturnValue({
    address: "0x1234567890123456789012345678901234567890",
    signTypedData: jest.fn(),
  }),
  readContract: jest.fn(),
} as unknown as EvmWalletProvider;

/**
 * Returns the URL a mocked fetch was called with, whether it got a string or a Request.
 *
 * @param arg - The first argument passed to fetch
 * @returns The parsed URL
 */
function calledWith(arg: unknown): URL {
  return new URL(arg instanceof Request ? arg.url : String(arg));
}

describe("ToolVouchActionProvider", () => {
  const fetchMock = jest.fn();
  global.fetch = fetchMock;

  let provider: ToolVouchActionProvider;

  beforeEach(() => {
    jest.resetAllMocks();
    (mockWalletProvider.toSigner as jest.Mock).mockReturnValue({
      address: "0x1234567890123456789012345678901234567890",
      signTypedData: jest.fn(),
    });
    provider = toolvouchActionProvider({ maxPaymentUsdc: 0.05 });
  });

  describe("constructor", () => {
    it("rejects a negative maxPaymentUsdc", () => {
      expect(() => toolvouchActionProvider({ maxPaymentUsdc: -1 })).toThrow(
        "Invalid maxPaymentUsdc",
      );
    });
  });

  describe("supportsNetwork", () => {
    it("supports Base mainnet only", () => {
      expect(provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-mainnet" })).toBe(
        true,
      );
      expect(provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-sepolia" })).toBe(
        false,
      );
      expect(
        provider.supportsNetwork({ protocolFamily: "evm", networkId: "ethereum-mainnet" }),
      ).toBe(false);
    });
  });

  describe("schemas", () => {
    it("validates token addresses", () => {
      expect(
        CheckTokenSchema.safeParse({ tokenAddress: "0x532f27101965dd16442E59d40670FaF5eBB142E4" })
          .success,
      ).toBe(true);
      expect(CheckTokenSchema.safeParse({ tokenAddress: "0x123" }).success).toBe(false);
    });

    it("requires a task", () => {
      expect(FindToolsSchema.safeParse({ task: "", maxPriceUsd: null }).success).toBe(false);
      expect(RouteTaskSchema.safeParse({ task: "web search", query: "x402" }).success).toBe(true);
    });
  });

  describe("findTools", () => {
    it("returns ranked tools on success", async () => {
      const results = [{ rank: 1, resource: "https://api.example.com/search", price_usd: 0.005 }];
      fetchMock.mockResolvedValue({ ok: true, json: jest.fn().mockResolvedValue({ results }) });

      const result = await provider.findTools({ task: "web search", maxPriceUsd: 0.01 });

      expect(JSON.parse(result)).toEqual(results);
      const calledUrl = calledWith(fetchMock.mock.calls[0][0]);
      expect(calledUrl.pathname).toBe("/api/search");
      expect(calledUrl.searchParams.get("task")).toBe("web search");
      expect(calledUrl.searchParams.get("max_price_usd")).toBe("0.01");
    });

    it("reports when nothing matches", async () => {
      fetchMock.mockResolvedValue({ ok: true, json: jest.fn().mockResolvedValue({ results: [] }) });
      const result = await provider.findTools({ task: "zzqx", maxPriceUsd: null });
      expect(result).toContain("No verified tools found");
    });

    it("handles HTTP errors", async () => {
      fetchMock.mockResolvedValue({ ok: false, status: 503 });
      const result = await provider.findTools({ task: "web search", maxPriceUsd: null });
      expect(result).toContain("Error finding tools");
    });
  });

  describe("paid actions", () => {
    it("returns an error when routing finds no tool", async () => {
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ ok: false, error: "no verified tool matches" }), {
          status: 404,
        }),
      );
      const result = await provider.routeTask(mockWalletProvider, { task: "zzqx", query: "x" });
      expect(result).toContain("Error routing task: HTTP 404");
      const calledUrl = calledWith(fetchMock.mock.calls[0][0]);
      expect(calledUrl.pathname).toBe("/api/plan");
      expect(calledUrl.searchParams.get("max_price_usd")).toBe("0.05");
    });

    const step = (resource: string, extra: Record<string, unknown> = {}) => ({
      resource,
      service: "example",
      price_usd: 0.005,
      network: "eip155:8453",
      pay_to: "0x00000000000000000000000000000000000000aa",
      request: {
        url: resource + "?q=x402",
        method: "GET",
        headers: { accept: "application/json" },
      },
      expect_keys: ["results"],
      ...extra,
    });
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });

    it("calls the planned tool directly and fails over on a bad answer", async () => {
      fetchMock
        .mockResolvedValueOnce(
          json({
            ok: true,
            steps: [step("https://a.example/search"), step("https://b.example/search")],
          }),
        )
        .mockResolvedValueOnce(json({ error: "upstream down" }, 200))
        .mockResolvedValueOnce(json({ results: [{ title: "x402" }] }));
      const result = JSON.parse(
        await provider.routeTask(mockWalletProvider, { task: "web search", query: "x402" }),
      );
      expect(result.ok).toBe(true);
      expect(result.provider.resource).toBe("https://b.example/search");
      expect(result.attempts.map((a: { note: string }) => a.note)).toEqual(["error-payload", "ok"]);
      expect(calledWith(fetchMock.mock.calls[1][0]).hostname).toBe("a.example");
      expect(calledWith(fetchMock.mock.calls[2][0]).hostname).toBe("b.example");
    });

    it("skips planned tools above the price limit", async () => {
      fetchMock.mockResolvedValueOnce(
        json({ ok: true, steps: [step("https://a.example/search", { price_usd: 0.5 })] }),
      );
      const result = await provider.routeTask(mockWalletProvider, {
        task: "web search",
        query: "x402",
      });
      expect(result).toContain("every planned tool failed");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("passes through a free response from the token check", async () => {
      const report = { verdict: "LIKELY_SAFE", risk_score: 0 };
      fetchMock.mockResolvedValue(new Response(JSON.stringify(report), { status: 200 }));
      const result = await provider.checkToken(mockWalletProvider, {
        tokenAddress: "0x532f27101965dd16442E59d40670FaF5eBB142E4",
      });
      expect(JSON.parse(result)).toEqual(report);
      expect(calledWith(fetchMock.mock.calls[0][0]).hostname).toBe(
        "tokenvouch.tbyuh88.workers.dev",
      );
    });

    it("handles network errors", async () => {
      fetchMock.mockRejectedValue(new Error("Network error"));
      const result = await provider.checkToken(mockWalletProvider, {
        tokenAddress: "0x532f27101965dd16442E59d40670FaF5eBB142E4",
      });
      expect(result).toContain("Error checking token");
      expect(result).toContain("Network error");
    });
  });
});
