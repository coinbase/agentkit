import { KillflagActionProvider } from "./killflagActionProvider";
import { CheckTokenRiskSchema } from "./schemas";
import { EvmWalletProvider } from "../../wallet-providers";
import { Network } from "../../network";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";

jest.mock("@x402/fetch");
jest.mock("@x402/evm/exact/client");

const mockFetchWithPayment = jest.fn();
const mockClient = { setSpendControls: jest.fn(), registerPolicy: jest.fn() };

jest
  .mocked(x402Client)
  .mockImplementation(() => mockClient as unknown as InstanceType<typeof x402Client>);
jest.mocked(wrapFetchWithPayment).mockReturnValue(mockFetchWithPayment);
jest.mocked(registerExactEvmScheme).mockImplementation(() => mockClient as never);

const TOKEN = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

describe("KillflagActionProvider", () => {
  let provider: KillflagActionProvider;
  let wallet: jest.Mocked<EvmWalletProvider>;

  beforeEach(() => {
    jest.clearAllMocks();
    provider = new KillflagActionProvider();
    wallet = {
      toSigner: jest
        .fn()
        .mockReturnValue({ address: "0x1234567890123456789012345678901234567890" }),
      readContract: jest.fn(),
      getNetwork: jest.fn().mockReturnValue({ protocolFamily: "evm", networkId: "base-mainnet" }),
    } as unknown as jest.Mocked<EvmWalletProvider>;
  });

  describe("schema", () => {
    it("accepts an address and defaults chain to base", () => {
      const parsed = CheckTokenRiskSchema.parse({ address: TOKEN });
      expect(parsed.chain).toBe("base");
    });

    it("rejects a bad address or chain", () => {
      expect(CheckTokenRiskSchema.safeParse({ address: "0x123" }).success).toBe(false);
      expect(CheckTokenRiskSchema.safeParse({ address: TOKEN, chain: "bsc" }).success).toBe(false);
    });
  });

  describe("checkTokenRisk", () => {
    it("calls the risk endpoint with payment and returns the verdict", async () => {
      const card = { verdict: "GO", use: { block_trade: false } };
      mockFetchWithPayment.mockResolvedValue(new Response(JSON.stringify(card), { status: 200 }));

      const result = await provider.checkTokenRisk(wallet, { address: TOKEN, chain: "eth" });

      expect(mockFetchWithPayment).toHaveBeenCalledWith(
        `https://killflag-production.up.railway.app/v1/risk?chain=eth&address=${TOKEN}`,
        { method: "GET", redirect: "error" },
      );
      expect(mockClient.setSpendControls).toHaveBeenCalledWith({ maxAmountPerPayment: 0.1 });
      expect(JSON.parse(result)).toEqual(card);
    });

    it("only allows payment on Base", async () => {
      mockFetchWithPayment.mockResolvedValue(new Response("{}", { status: 200 }));
      await provider.checkTokenRisk(wallet, { address: TOKEN, chain: "base" });

      const policy = mockClient.registerPolicy.mock.calls[0][0];
      const kept = policy(2, [{ network: "eip155:8453" }, { network: "eip155:1" }]);
      expect(kept).toEqual([{ network: "eip155:8453" }]);
    });

    it("uses the configured spend cap", async () => {
      provider = new KillflagActionProvider({ maxPaymentUsdc: 0.06 });
      mockFetchWithPayment.mockResolvedValue(new Response("{}", { status: 200 }));
      await provider.checkTokenRisk(wallet, { address: TOKEN, chain: "base" });
      expect(mockClient.setSpendControls).toHaveBeenCalledWith({ maxAmountPerPayment: 0.06 });
    });

    it("returns an error string on a failed check", async () => {
      mockFetchWithPayment.mockResolvedValue(new Response("not a token", { status: 400 }));
      const result = await provider.checkTokenRisk(wallet, { address: TOKEN, chain: "base" });
      expect(result).toContain("HTTP 400");
    });

    it("returns an error string when the request throws", async () => {
      mockFetchWithPayment.mockRejectedValue(new Error("network down"));
      const result = await provider.checkTokenRisk(wallet, { address: TOKEN, chain: "base" });
      expect(result).toContain("network down");
    });
  });

  describe("constructor", () => {
    it("rejects an invalid spend cap", () => {
      expect(() => new KillflagActionProvider({ maxPaymentUsdc: -1 })).toThrow();
    });
  });

  describe("supportsNetwork", () => {
    it("supports Base mainnet only", () => {
      expect(
        provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-mainnet" } as Network),
      ).toBe(true);
      expect(
        provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-sepolia" } as Network),
      ).toBe(false);
      expect(
        provider.supportsNetwork({ protocolFamily: "svm", networkId: "solana-mainnet" } as Network),
      ).toBe(false);
    });
  });
});
