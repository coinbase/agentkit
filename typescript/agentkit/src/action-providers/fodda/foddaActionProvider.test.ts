import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { EvmWalletProvider } from "../../wallet-providers";
import { Network } from "../../network";
import { foddaActionProvider, FoddaActionProvider } from "./foddaActionProvider";
import { FoddaConsultExpertSchema, FoddaListGraphsSchema, FoddaSearchSchema } from "./schemas";

jest.mock("@x402/fetch", () => ({
  x402Client: jest.fn(),
  wrapFetchWithPayment: jest.fn(),
}));

jest.mock("@x402/evm/exact/client", () => ({
  registerExactEvmScheme: jest.fn(),
}));

describe("Fodda Action Provider", () => {
  let provider: FoddaActionProvider;
  let mockWallet: jest.Mocked<EvmWalletProvider>;
  let mockFetch: jest.Mock;
  let mockPaidFetch: jest.Mock;
  let mockSetSpendControls: jest.Mock;
  let mockRegisterPolicy: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.FODDA_API_KEY;

    mockSetSpendControls = jest.fn();
    mockRegisterPolicy = jest.fn();
    (x402Client as unknown as jest.Mock).mockImplementation(() => ({
      setSpendControls: mockSetSpendControls,
      registerPolicy: mockRegisterPolicy,
    }));

    mockPaidFetch = jest.fn();
    (wrapFetchWithPayment as jest.Mock).mockReturnValue(mockPaidFetch);

    provider = foddaActionProvider();
    mockWallet = {
      toSigner: jest
        .fn()
        .mockReturnValue({ address: "0x1234567890abcdef1234567890abcdef12345678" }),
      readContract: jest.fn(),
      getNetwork: jest.fn().mockReturnValue({ protocolFamily: "evm", networkId: "base-mainnet" }),
    } as unknown as jest.Mocked<EvmWalletProvider>;

    mockFetch = jest.fn();
    global.fetch = mockFetch;
  });

  describe("Configuration", () => {
    it("should reject negative maxPaymentUsdc", () => {
      expect(() => foddaActionProvider({ maxPaymentUsdc: -0.05 })).toThrow(
        /Invalid maxPaymentUsdc/,
      );
    });

    it("should reject non-finite maxPaymentUsdc", () => {
      expect(() => foddaActionProvider({ maxPaymentUsdc: Number.NaN })).toThrow(
        /Invalid maxPaymentUsdc/,
      );
    });
  });

  describe("Schema Validation", () => {
    it("should parse valid search input with defaults", () => {
      const parsed = FoddaSearchSchema.parse({ query: "agentic commerce" });
      expect(parsed).toEqual({ query: "agentic commerce", scope: "domain", limit: 5 });
    });

    it("should reject empty search query", () => {
      const result = FoddaSearchSchema.safeParse({ query: "" });
      expect(result.success).toBe(false);
    });

    it("should reject invalid graphSlug characters", () => {
      const result = FoddaSearchSchema.safeParse({
        query: "retail",
        graphSlug: "../admin",
      });
      expect(result.success).toBe(false);
    });

    it("should parse valid list graphs input", () => {
      expect(FoddaListGraphsSchema.parse({ query: "retail" })).toEqual({ query: "retail" });
    });

    it("should parse valid consult expert input", () => {
      expect(
        FoddaConsultExpertSchema.parse({
          expertSlug: "piers-fawkes",
          message: "What is next for physical retail?",
        }),
      ).toEqual({
        expertSlug: "piers-fawkes",
        message: "What is next for physical retail?",
      });
    });
  });

  describe("supportsNetwork", () => {
    it("should return true for base-mainnet", () => {
      expect(
        provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-mainnet" } as Network),
      ).toBe(true);
    });

    it("should return true for chainId 8453", () => {
      expect(provider.supportsNetwork({ protocolFamily: "evm", chainId: "8453" } as Network)).toBe(
        true,
      );
    });

    it("should return false for base-sepolia", () => {
      expect(
        provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-sepolia" } as Network),
      ).toBe(false);
    });

    it("should return false for ethereum-mainnet", () => {
      expect(
        provider.supportsNetwork({
          protocolFamily: "evm",
          networkId: "ethereum-mainnet",
        } as Network),
      ).toBe(false);
    });
  });

  describe("listFoddaGraphs", () => {
    it("should fetch catalog from /v1/graphs without payment", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: jest.fn().mockResolvedValue('{"graphs":[{"slug":"psfk-retail"}]}'),
      });

      const result = await provider.listFoddaGraphs(mockWallet, { query: "retail" });

      expect(result).toBe('{"graphs":[{"slug":"psfk-retail"}]}');
      expect(mockFetch).toHaveBeenCalledWith("https://api.fodda.ai/v1/graphs?q=retail", {
        method: "GET",
      });
      expect(wrapFetchWithPayment).not.toHaveBeenCalled();
    });
  });

  describe("searchFodda", () => {
    it("should call /v1/search/domain via x402 with spend cap and Base network policy", async () => {
      mockPaidFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: jest.fn().mockResolvedValue('{"results":[{"trend":"Agentic Checkout"}]}'),
      });

      const result = await provider.searchFodda(mockWallet, {
        query: "agentic commerce",
        scope: "domain",
        limit: 5,
      });

      expect(result).toBe('{"results":[{"trend":"Agentic Checkout"}]}');
      expect(mockSetSpendControls).toHaveBeenCalledWith({ maxAmountPerPayment: 0.1 });
      expect(mockRegisterPolicy).toHaveBeenCalledTimes(1);
      expect(registerExactEvmScheme).toHaveBeenCalledTimes(1);
      expect(mockPaidFetch).toHaveBeenCalledWith(
        "https://api.fodda.ai/v1/search/domain?q=agentic+commerce&limit=5",
        { method: "GET", redirect: "error" },
      );

      // Verify network policy only allows Base Mainnet identifiers
      const policyFn = mockRegisterPolicy.mock.calls[0][0];
      const filtered = policyFn(2, [
        { network: "eip155:8453" },
        { network: "base" },
        { network: "eip155:1" },
      ]);
      expect(filtered).toEqual([{ network: "eip155:8453" }, { network: "base" }]);
    });

    it("should route to /v1/graphs/{slug}/search when graphSlug is provided", async () => {
      mockPaidFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: jest.fn().mockResolvedValue('{"ok":true}'),
      });

      await provider.searchFodda(mockWallet, {
        query: "autonomous stores",
        scope: "domain",
        graphSlug: "retail",
        limit: 3,
      });

      expect(mockPaidFetch).toHaveBeenCalledWith(
        "https://api.fodda.ai/v1/graphs/retail/search?q=autonomous+stores&limit=3",
        { method: "GET", redirect: "error" },
      );
    });

    it("should bypass x402 when apiKey is configured", async () => {
      const apiKeyProvider = foddaActionProvider({ apiKey: "test-key-123" });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: jest.fn().mockResolvedValue('{"ok":true}'),
      });

      const result = await apiKeyProvider.searchFodda(mockWallet, {
        query: "retail",
        scope: "report",
        limit: 5,
      });

      expect(result).toBe('{"ok":true}');
      expect(wrapFetchWithPayment).not.toHaveBeenCalled();
      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = mockFetch.mock.calls[0];
      expect(calledUrl).toBe("https://api.fodda.ai/v1/search/report?q=retail&limit=5");
      expect((calledInit.headers as Headers).get("X-API-Key")).toBe("test-key-123");
    });
  });

  describe("consultFoddaExpert", () => {
    it("should POST to /v1/human-agents/consult via x402", async () => {
      mockPaidFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: jest.fn().mockResolvedValue('{"answer":"Stores are becoming media."}'),
      });

      const result = await provider.consultFoddaExpert(mockWallet, {
        expertSlug: "piers-fawkes",
        message: "What is the future of retail?",
      });

      expect(result).toBe('{"answer":"Stores are becoming media."}');
      expect(mockPaidFetch).toHaveBeenCalledWith("https://api.fodda.ai/v1/human-agents/consult", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expert_slug: "piers-fawkes",
          message: "What is the future of retail?",
        }),
        redirect: "error",
      });
    });
  });
});
