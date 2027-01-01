import { IafriActionProvider, iafriActionProvider } from "./iafriActionProvider";
import { EvmWalletProvider, SvmWalletProvider, WalletProvider } from "../../wallet-providers";
import { Network } from "../../network";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { registerExactSvmScheme } from "@x402/svm/exact/client";
import * as x402Utils from "../x402/utils";

jest.mock("@x402/fetch");
jest.mock("@x402/evm/exact/client");
jest.mock("@x402/svm/exact/client");
jest.mock("../x402/utils");

const mockFetchWithPayment = jest.fn();
const mockNoRedirectFetch = jest.fn();
const mockX402Client = {
  setSpendControls: jest.fn(),
  registerPolicy: jest.fn(),
};

const makeMockEvmWalletProvider = (networkId = "base-mainnet"): EvmWalletProvider => {
  const provider = Object.create(EvmWalletProvider.prototype);
  provider.toSigner = jest
    .fn()
    .mockReturnValue({ address: "0x1234567890abcdef1234567890abcdef12345678" });
  provider.readContract = jest.fn();
  provider.getNetwork = jest.fn().mockReturnValue({ protocolFamily: "evm", networkId });
  return provider as EvmWalletProvider;
};

const makeMockSvmWalletProvider = (networkId = "solana-mainnet"): SvmWalletProvider => {
  const provider = Object.create(SvmWalletProvider.prototype);
  provider.toSigner = jest
    .fn()
    .mockResolvedValue({ address: "So11111111111111111111111111111111111111112" });
  provider.getNetwork = jest.fn().mockReturnValue({ protocolFamily: "svm", networkId });
  return provider as SvmWalletProvider;
};

const makeJsonResponse = (
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response => {
  const headers = new Headers({
    "content-type": "application/json",
    ...extraHeaders,
  });
  return {
    status,
    headers,
    json: jest.fn().mockResolvedValue(body),
    text: jest.fn().mockResolvedValue(JSON.stringify(body)),
  } as unknown as Response;
};

describe("IafriActionProvider", () => {
  let provider: IafriActionProvider;
  let evmWallet: EvmWalletProvider;
  let svmWallet: SvmWalletProvider;

  beforeEach(() => {
    jest.clearAllMocks();

    jest
      .mocked(x402Client)
      .mockImplementation(() => mockX402Client as unknown as InstanceType<typeof x402Client>);
    jest.mocked(wrapFetchWithPayment).mockReturnValue(mockFetchWithPayment);
    jest
      .mocked(registerExactEvmScheme)
      .mockImplementation(() => mockX402Client as unknown as InstanceType<typeof x402Client>);
    jest
      .mocked(registerExactSvmScheme)
      .mockImplementation(() => mockX402Client as unknown as InstanceType<typeof x402Client>);

    jest
      .mocked(x402Utils.createNoRedirectFetch)
      .mockReturnValue(mockNoRedirectFetch as unknown as typeof fetch);
    jest.mocked(x402Utils.getX402Networks).mockImplementation((network: Network) => {
      if (network.networkId === "base-mainnet") {
        return ["base", "eip155:8453"];
      }
      if (network.networkId === "solana-mainnet") {
        return ["solana", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"];
      }
      return network.networkId ? [network.networkId] : [];
    });
    jest.mocked(x402Utils.buildUrlWithParams).mockImplementation((url, params) => {
      if (!params || Object.keys(params).length === 0) {
        return url;
      }
      const u = new URL(url);
      for (const [k, v] of Object.entries(params)) {
        u.searchParams.set(k, v);
      }
      return u.toString();
    });
    jest.mocked(x402Utils.handleHttpError).mockImplementation((error, url) =>
      JSON.stringify({
        error: true,
        message: error instanceof Error ? error.message : String(error),
        url,
      }),
    );

    provider = iafriActionProvider();
    evmWallet = makeMockEvmWalletProvider();
    svmWallet = makeMockSvmWalletProvider();
  });

  describe("supportsNetwork", () => {
    it("supports base-mainnet and solana-mainnet", () => {
      expect(provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-mainnet" })).toBe(
        true,
      );
      expect(provider.supportsNetwork({ protocolFamily: "svm", networkId: "solana-mainnet" })).toBe(
        true,
      );
    });

    it("returns false for unsupported networks", () => {
      expect(provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-sepolia" })).toBe(
        false,
      );
      expect(
        provider.supportsNetwork({ protocolFamily: "evm", networkId: "ethereum-mainnet" }),
      ).toBe(false);
    });
  });

  describe("iafri_tx_guard", () => {
    it("calls /x402/tx-guard with query parameters and decodes payment proof", async () => {
      const proof = { transaction: "0xabc123", network: "eip155:8453" };
      mockFetchWithPayment.mockResolvedValueOnce(
        makeJsonResponse({ verdict: "allow", risk_score: 0 }, 200, {
          "payment-response": btoa(JSON.stringify(proof)),
        }),
      );

      const result = JSON.parse(
        await provider.txGuard(evmWallet, {
          to: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
          from: null,
          token: "USDC",
          amount_usd: 25,
          chain: "base",
        }),
      );

      expect(result.success).toBe(true);
      expect(result.status).toBe(200);
      expect(result.data).toEqual({ verdict: "allow", risk_score: 0 });
      expect(result.paymentProof).toEqual(proof);
      expect(mockX402Client.setSpendControls).toHaveBeenCalledWith({ maxAmountPerPayment: 0.05 });
      expect(registerExactEvmScheme).toHaveBeenCalledTimes(1);
      expect(mockFetchWithPayment).toHaveBeenCalledWith(
        "https://x402.iafri.com/x402/tx-guard?to=0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045&token=USDC&amount_usd=25&chain=base",
        { method: "GET", headers: { Accept: "application/json" } },
      );
    });
  });

  describe("iafri_ofac_screen", () => {
    it("returns validation error if both address and name are null", async () => {
      const result = JSON.parse(
        await provider.ofacScreen(evmWallet, { address: null, name: null }),
      );

      expect(result.error).toBe(true);
      expect(result.message).toBe("Missing required parameter");
      expect(mockFetchWithPayment).not.toHaveBeenCalled();
    });

    it("calls /x402/ofac-screen using SVM wallet provider", async () => {
      mockFetchWithPayment.mockResolvedValueOnce(
        makeJsonResponse({ verdict: "allow", matches: [] }),
      );

      const result = JSON.parse(
        await provider.ofacScreen(svmWallet, {
          address: "0x294c85D85ce548c43a66849dFCa589816f799d4a",
          name: "Lazarus Group",
        }),
      );

      expect(result.success).toBe(true);
      expect(result.data).toEqual({ verdict: "allow", matches: [] });
      expect(registerExactSvmScheme).toHaveBeenCalledTimes(1);
      expect(mockFetchWithPayment).toHaveBeenCalledWith(
        "https://x402.iafri.com/x402/ofac-screen?address=0x294c85D85ce548c43a66849dFCa589816f799d4a&name=Lazarus+Group",
        { method: "GET", headers: { Accept: "application/json" } },
      );
    });
  });

  describe("iafri_base_swap_quote", () => {
    it("calls /x402/base-swap-quote with custom baseUrl", async () => {
      const customProvider = iafriActionProvider({
        baseUrl: "https://custom.iafri.test/",
        maxPaymentUsdc: 0.1,
      });
      mockFetchWithPayment.mockResolvedValueOnce(
        makeJsonResponse({ ok: true, chain: "base", amount_out: "250000000" }),
      );

      const result = JSON.parse(
        await customProvider.baseSwapQuote(evmWallet, {
          token_in: "WETH",
          token_out: "USDC",
          amount_in: "100000000000000000",
        }),
      );

      expect(result.success).toBe(true);
      expect(result.data.amount_out).toBe("250000000");
      expect(mockX402Client.setSpendControls).toHaveBeenCalledWith({ maxAmountPerPayment: 0.1 });
      expect(mockFetchWithPayment).toHaveBeenCalledWith(
        "https://custom.iafri.test/x402/base-swap-quote?token_in=WETH&token_out=USDC&amount_in=100000000000000000",
        { method: "GET", headers: { Accept: "application/json" } },
      );
    });
  });

  describe("iafri_perp_funding_arb", () => {
    it("calls /x402/perp-funding-arb with filter parameters", async () => {
      mockFetchWithPayment.mockResolvedValueOnce(
        makeJsonResponse({
          ok: true,
          count: 1,
          opportunities: [{ coin: "BTC", net_arb_apr: 14.2 }],
        }),
      );

      const result = JSON.parse(
        await provider.perpFundingArb(evmWallet, {
          coin: "BTC",
          limit: 5,
          min_apr_spread: 10,
        }),
      );

      expect(result.success).toBe(true);
      expect(result.data.opportunities[0].coin).toBe("BTC");
      expect(mockFetchWithPayment).toHaveBeenCalledWith(
        "https://x402.iafri.com/x402/perp-funding-arb?coin=BTC&limit=5&min_apr_spread=10",
        { method: "GET", headers: { Accept: "application/json" } },
      );
    });
  });

  describe("error handling", () => {
    it("returns error for unsupported wallet provider", async () => {
      const unknownWallet = {
        getNetwork: jest
          .fn()
          .mockReturnValue({ protocolFamily: "other", networkId: "base-mainnet" }),
      } as unknown as WalletProvider;

      const result = JSON.parse(
        await provider.baseSwapQuote(unknownWallet, {
          token_in: null,
          token_out: null,
          amount_in: null,
        }),
      );

      expect(result.error).toBe(true);
      expect(result.message).toBe("Unsupported wallet provider");
    });

    it("handles non-200 HTTP responses without marking success", async () => {
      mockFetchWithPayment.mockResolvedValueOnce(
        makeJsonResponse({ error: "Payment Required" }, 402),
      );

      const result = JSON.parse(
        await provider.perpFundingArb(evmWallet, {
          coin: null,
          limit: null,
          min_apr_spread: null,
        }),
      );

      expect(result.success).toBe(false);
      expect(result.status).toBe(402);
    });

    it("delegates thrown network errors to handleHttpError", async () => {
      mockFetchWithPayment.mockRejectedValueOnce(new Error("Network timeout"));

      const result = JSON.parse(
        await provider.txGuard(evmWallet, {
          to: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
          from: null,
          token: null,
          amount_usd: null,
          chain: null,
        }),
      );

      expect(result.error).toBe(true);
      expect(result.message).toBe("Network timeout");
      expect(x402Utils.handleHttpError).toHaveBeenCalledTimes(1);
    });

    it("rejects invalid maxPaymentUsdc configuration", async () => {
      const invalidProvider = iafriActionProvider({ maxPaymentUsdc: -1 });
      const result = JSON.parse(
        await invalidProvider.perpFundingArb(evmWallet, {
          coin: null,
          limit: null,
          min_apr_spread: null,
        }),
      );

      expect(result.error).toBe(true);
      expect(result.message).toContain("Invalid maxPaymentUsdc");
    });
  });
});
