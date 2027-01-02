import { papertrailActionProvider, PaperTrailActionProvider } from "./papertrailActionProvider";
import { EvmWalletProvider } from "../../wallet-providers";
import { Network } from "../../network";

describe("PaperTrailActionProvider", () => {
  let provider: PaperTrailActionProvider;
  let mockWallet: jest.Mocked<EvmWalletProvider>;

  beforeEach(() => {
    jest.clearAllMocks();
    provider = papertrailActionProvider();
    mockWallet = {
      getName: jest.fn().mockReturnValue("evm_wallet_provider"),
      getNetwork: jest.fn().mockReturnValue({
        networkId: "base-mainnet",
        protocolFamily: "evm",
      }),
    } as unknown as jest.Mocked<EvmWalletProvider>;
  });

  describe("supportsNetwork", () => {
    it("should return true for base-mainnet", () => {
      const network: Network = {
        networkId: "base-mainnet",
        protocolFamily: "evm",
      };
      expect(provider.supportsNetwork(network)).toBe(true);
    });

    it("should return false for ethereum-mainnet", () => {
      const network: Network = {
        networkId: "ethereum-mainnet",
        protocolFamily: "evm",
      };
      expect(provider.supportsNetwork(network)).toBe(false);
    });

    it("should return false for base-sepolia", () => {
      const network: Network = {
        networkId: "base-sepolia",
        protocolFamily: "evm",
      };
      expect(provider.supportsNetwork(network)).toBe(false);
    });
  });

  describe("action methods", () => {
    const originalFetch = global.fetch;

    afterEach(() => {
      global.fetch = originalFetch;
    });

    it("should handle successful response for getOracleArbSniper", async () => {
      const mockData = {
        opportunities: [
          { conditionId: "0xabc", currentAsk: 0.985, arbYieldPercent: 1.5 },
        ],
      };

      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockData,
      } as Response);

      const res = await provider.getOracleArbSniper(mockWallet, {});
      const parsed = JSON.parse(res);
      expect(parsed.opportunities).toHaveLength(1);
      expect(parsed.opportunities[0].conditionId).toBe("0xabc");
    });

    it("should handle HTTP 402 Payment Required", async () => {
      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: false,
        status: 402,
        statusText: "Payment Required",
      } as Response);

      const res = await provider.getWeatherConsensus(mockWallet, {});
      expect(res).toContain("HTTP 402 Payment Required");
      expect(res).toContain("polymarket-weather-consensus");
    });

    it("should handle HTTP error status", async () => {
      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: "Internal Server Error",
      } as Response);

      const res = await provider.getBreakingResolution(mockWallet, {});
      expect(res).toContain("HTTP 500");
    });

    it("should handle network exception / abort timeout", async () => {
      global.fetch = jest.fn().mockRejectedValueOnce(new Error("The operation was aborted due to timeout"));

      const res = await provider.getBaseGasOracle(mockWallet, {});
      expect(res).toContain("Error fetching base-gas-oracle: The operation was aborted due to timeout");
    });
  });
});
