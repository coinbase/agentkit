import {
  tokenVerdictActionProvider,
  DEFAULT_TOKEN_VERDICT_API_URL,
} from "./tokenVerdictActionProvider";
import { EvmWalletProvider } from "../../wallet-providers";

const mockPaidFetch = jest.fn();
const mockSetSpendControls = jest.fn();
const mockRegisterPolicy = jest.fn();

jest.mock("@x402/fetch", () => ({
  x402Client: jest.fn().mockImplementation(() => ({
    setSpendControls: mockSetSpendControls,
    registerPolicy: mockRegisterPolicy,
  })),
  wrapFetchWithPayment: jest.fn(() => mockPaidFetch),
}));

jest.mock("@x402/evm/exact/client", () => ({
  registerExactEvmScheme: jest.fn(),
}));

const AERO = "0x940181a94A35A4569E4529A3CDfB74e38FD98631";

const jsonResponse = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body),
});

describe("TokenVerdictActionProvider", () => {
  const provider = tokenVerdictActionProvider();

  const mockWallet = {
    getAddress: jest.fn().mockReturnValue("0x1234567890abcdef1234567890abcdef12345678"),
    getNetwork: jest
      .fn()
      .mockReturnValue({ protocolFamily: "evm", networkId: "base-mainnet", chainId: "8453" }),
    toSigner: jest.fn().mockReturnValue({
      address: "0x1234567890abcdef1234567890abcdef12345678",
      signMessage: jest.fn(),
      signTypedData: jest.fn(),
    }),
    readContract: jest.fn(),
  } as unknown as EvmWalletProvider;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("supportsNetwork", () => {
    it("supports Base mainnet", () => {
      expect(provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-mainnet" })).toBe(
        true,
      );
    });
    it("does not support other networks", () => {
      expect(provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-sepolia" })).toBe(
        false,
      );
      expect(provider.supportsNetwork({ protocolFamily: "svm", networkId: "solana-mainnet" })).toBe(
        false,
      );
    });
  });

  describe("getTokenVerdict", () => {
    it("calls /verdict with the token and chain and returns the verdict", async () => {
      mockPaidFetch.mockResolvedValue(
        jsonResponse(200, { grade: "B", one_liner: "AERO can be sold." }),
      );
      const out = JSON.parse(
        await provider.getTokenVerdict(mockWallet, { tokenAddress: AERO, chain: "base" }),
      );
      expect(out).toMatchObject({ success: true, grade: "B" });
      const url = new URL(mockPaidFetch.mock.calls[0][0]);
      expect(url.origin + url.pathname).toBe(`${DEFAULT_TOKEN_VERDICT_API_URL}/verdict`);
      expect(url.searchParams.get("tokenAddress")).toBe(AERO);
      expect(url.searchParams.get("chain")).toBe("base");
    });

    it("caps spend and only pays on Base", async () => {
      mockPaidFetch.mockResolvedValue(jsonResponse(200, { grade: "A" }));
      await provider.getTokenVerdict(mockWallet, { tokenAddress: AERO, chain: "base" });
      expect(mockSetSpendControls).toHaveBeenCalledWith({ maxAmountPerPayment: 0.05 });
      const policy = mockRegisterPolicy.mock.calls[0][0];
      expect(policy(2, [{ network: "eip155:8453" }, { network: "eip155:1" }])).toEqual([
        { network: "eip155:8453" },
      ]);
    });

    it("rejects an invalid address without paying", async () => {
      const out = await provider.getTokenVerdict(mockWallet, {
        tokenAddress: "0x123",
        chain: "base",
      });
      expect(out).toContain("not a valid EVM token address");
      expect(mockPaidFetch).not.toHaveBeenCalled();
    });

    it("accepts a Solana mint", async () => {
      mockPaidFetch.mockResolvedValue(jsonResponse(200, { grade: "A" }));
      const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
      await provider.getTokenVerdict(mockWallet, { tokenAddress: mint, chain: "solana" });
      expect(new URL(mockPaidFetch.mock.calls[0][0]).searchParams.get("chain")).toBe("solana");
    });

    it("reports a 404 as no data", async () => {
      mockPaidFetch.mockResolvedValue(jsonResponse(404, { error: "not_found" }));
      const out = JSON.parse(
        await provider.getTokenVerdict(mockWallet, { tokenAddress: AERO, chain: "base" }),
      );
      expect(out.success).toBe(false);
    });

    it("returns an error string when the request throws", async () => {
      mockPaidFetch.mockRejectedValue(new Error("network down"));
      const out = await provider.getTokenVerdict(mockWallet, { tokenAddress: AERO, chain: "base" });
      expect(out).toContain("network down");
    });
  });

  describe("vetToken", () => {
    it("calls /vet with address and chain", async () => {
      mockPaidFetch.mockResolvedValue(jsonResponse(200, { verdict: "clear" }));
      const out = JSON.parse(
        await provider.vetToken(mockWallet, { tokenAddress: AERO, chain: "base" }),
      );
      expect(out).toMatchObject({ success: true, verdict: "clear" });
      const url = new URL(mockPaidFetch.mock.calls[0][0]);
      expect(url.pathname).toBe("/vet");
      expect(url.searchParams.get("address")).toBe(AERO);
    });
  });

  it("uses a custom API URL and spend cap", async () => {
    const custom = tokenVerdictActionProvider({
      apiUrl: "https://example.com/",
      maxPaymentUsdc: 0.02,
    });
    mockPaidFetch.mockResolvedValue(jsonResponse(200, { grade: "A" }));
    await custom.getTokenVerdict(mockWallet, { tokenAddress: AERO, chain: "base" });
    expect(new URL(mockPaidFetch.mock.calls[0][0]).origin).toBe("https://example.com");
    expect(mockSetSpendControls).toHaveBeenCalledWith({ maxAmountPerPayment: 0.02 });
  });
});
