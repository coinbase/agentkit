import { holosolActionProvider } from "./holosolActionProvider";

describe("HolosolActionProvider", () => {
  const originalFetch = global.fetch;
  let mockFetch: jest.Mock;

  beforeEach(() => {
    mockFetch = jest.fn();
    global.fetch = mockFetch as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  describe("supportsNetwork", () => {
    it("should support all networks (EVM and Solana)", () => {
      const provider = holosolActionProvider();
      expect(provider.supportsNetwork()).toBe(true);
    });
  });

  describe("resolveRpcUrl", () => {
    it("should resolve default Solana and EVM endpoints", () => {
      const provider = holosolActionProvider();
      expect(provider.resolveRpcUrl("solana")).toBe("https://holosol.xyz/rpc");
      expect(provider.resolveRpcUrl("base")).toBe("https://holosol.xyz/evm/base");
    });

    it("should resolve Zero-SDK session URLs when sessionToken is provided", () => {
      const provider = holosolActionProvider({ sessionToken: "defaultTok" });
      expect(provider.resolveRpcUrl("solana")).toBe("https://holosol.xyz/s/defaultTok");
      expect(provider.resolveRpcUrl("arbitrum")).toBe(
        "https://holosol.xyz/s/defaultTok/evm/arbitrum",
      );
      expect(provider.resolveRpcUrl("base", "overrideTok")).toBe(
        "https://holosol.xyz/s/overrideTok/evm/base",
      );
    });
  });

  describe("rpcRequest", () => {
    it("should return JSON-RPC result on HTTP 200", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ jsonrpc: "2.0", id: 1, result: "ok" }),
      });

      const provider = holosolActionProvider();
      const raw = await provider.rpcRequest({
        chain: "solana",
        method: "getHealth",
        params: [],
        sessionToken: null,
        paymentSignature: null,
      });
      const parsed = JSON.parse(raw);

      expect(parsed.status).toBe("success");
      expect(parsed.httpStatus).toBe(200);
      expect(parsed.result).toBe("ok");
      expect(mockFetch).toHaveBeenCalledWith(
        "https://holosol.xyz/rpc",
        expect.objectContaining({ method: "POST" }),
      );
    });

    it("should return structured payment_required quote on HTTP 402", async () => {
      const headers = new Headers({ "PAYMENT-REQUIRED": "base64-payload" });
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 402,
        headers,
        json: async () => ({
          x402Version: 2,
          accepts: [{ scheme: "exact", network: "eip155:8453", amount: "100" }],
        }),
      });

      const provider = holosolActionProvider();
      const raw = await provider.rpcRequest({
        chain: "base",
        method: "eth_blockNumber",
        params: [],
        sessionToken: null,
        paymentSignature: null,
      });
      const parsed = JSON.parse(raw);

      expect(parsed.status).toBe("payment_required");
      expect(parsed.httpStatus).toBe(402);
      expect(parsed.endpoint).toBe("https://holosol.xyz/evm/base");
      expect(parsed.paymentRequiredHeader).toBe("base64-payload");
      expect(parsed.quote.x402Version).toBe(2);
    });

    it("should forward PAYMENT-SIGNATURE header when provided", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ jsonrpc: "2.0", id: 1, result: "0x1234" }),
      });

      const provider = holosolActionProvider();
      await provider.rpcRequest({
        chain: "base",
        method: "eth_blockNumber",
        params: [],
        sessionToken: null,
        paymentSignature: "signed-x402-proof",
      });

      expect(mockFetch).toHaveBeenCalledWith(
        "https://holosol.xyz/evm/base",
        expect.objectContaining({
          headers: expect.objectContaining({
            "PAYMENT-SIGNATURE": "signed-x402-proof",
          }),
        }),
      );
    });

    it("should return error message on non-402 HTTP error", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        headers: new Headers(),
        json: async () => ({ error: "upstream timeout" }),
      });

      const provider = holosolActionProvider();
      const result = await provider.rpcRequest({
        chain: "ethereum",
        method: "eth_blockNumber",
        params: null,
        sessionToken: null,
        paymentSignature: null,
      });

      expect(result).toContain("Error calling Holosol RPC (ethereum): HTTP 500");
    });
  });

  describe("getPricing", () => {
    it("should return live pricing JSON", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ x402Version: 2, ttlDays: 365 }),
      });

      const provider = holosolActionProvider();
      const raw = await provider.getPricing({});
      const parsed = JSON.parse(raw);

      expect(parsed.x402Version).toBe(2);
      expect(parsed.ttlDays).toBe(365);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://holosol.xyz/x402/pricing",
        expect.objectContaining({ headers: { Accept: "application/json" } }),
      );
    });
  });

  describe("claimSession", () => {
    it("should claim a confirmed deposit into a session URL", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          sessionToken: "hs_abc123",
          rpcUrl: "https://holosol.xyz/s/hs_abc123",
          credits: 580000,
        }),
      });

      const provider = holosolActionProvider();
      const raw = await provider.claimSession({
        chain: "solana",
        txSig: "5xExampleConfirmedSignature1234567890",
      });
      const parsed = JSON.parse(raw);

      expect(parsed.sessionToken).toBe("hs_abc123");
      expect(parsed.credits).toBe(580000);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://holosol.xyz/x402/claim",
        expect.objectContaining({ method: "POST" }),
      );
    });
  });

  describe("ftlMcpCall", () => {
    it("should invoke FTL Composer Streamable HTTP MCP tool", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ jsonrpc: "2.0", id: 1, result: { recipes: [] } }),
      });

      const provider = holosolActionProvider();
      const raw = await provider.ftlMcpCall({
        toolName: "ftl_intercompose_recipes",
        arguments: {},
      });
      const parsed = JSON.parse(raw);

      expect(parsed.httpStatus).toBe(200);
      expect(parsed.endpoint).toBe("https://ftl.holosol.xyz/mcp");
      expect(parsed.toolName).toBe("ftl_intercompose_recipes");
      expect(parsed.response.result).toEqual({ recipes: [] });
    });
  });
});
