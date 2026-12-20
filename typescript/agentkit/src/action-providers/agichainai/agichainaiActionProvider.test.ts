import { encodeFunctionData, erc20Abi } from "viem";
import { agichainaiActionProvider } from "./agichainaiActionProvider";
import { GuardedSwapSchema } from "./schemas";
import { EvmWalletProvider } from "../../wallet-providers";

const TOKEN = "0x940181a94A35A4569E4529A3CDfB74e38FD98631";
const TAKER = "0x1234567890123456789012345678901234567890";
const ROUTER = "0x6A000F20005980200259B80c5102003040001068";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

const fetchMock = jest.fn();
global.fetch = fetchMock;

const ok = (body: unknown) => ({ ok: true, status: 200, json: jest.fn().mockResolvedValue(body) });

describe("AgiChainAiActionProvider", () => {
  const provider = agichainaiActionProvider();
  let wallet: jest.Mocked<EvmWalletProvider>;

  beforeEach(() => {
    jest.resetAllMocks();
    wallet = {
      getAddress: jest.fn().mockReturnValue(TAKER),
      getNetwork: jest.fn().mockReturnValue({ protocolFamily: "evm", networkId: "base-mainnet" }),
      sendTransaction: jest.fn().mockResolvedValue("0xhash"),
      waitForTransactionReceipt: jest.fn().mockResolvedValue({ status: "success" }),
      readContract: jest.fn().mockResolvedValue(18),
    } as unknown as jest.Mocked<EvmWalletProvider>;
  });

  describe("supportsNetwork", () => {
    it("supports Base mainnet only", () => {
      expect(provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-mainnet" })).toBe(
        true,
      );
      expect(provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-sepolia" })).toBe(
        false,
      );
      expect(provider.supportsNetwork({ protocolFamily: "svm", networkId: "solana-mainnet" })).toBe(
        false,
      );
    });
  });

  describe("checkTokenSafety", () => {
    it("returns the verdict and drops upsell fields", async () => {
      fetchMock.mockResolvedValue(
        ok({
          token: TOKEN,
          verdict: "DANGER",
          score: 5,
          risks: ["HONEYPOT"],
          honeypot: true,
          fullPrice: "$0.05",
          holderAccess: "x",
        }),
      );
      const out = JSON.parse(await provider.checkTokenSafety({ tokenAddress: TOKEN }));
      expect(out.verdict).toBe("DANGER");
      expect(out.risks).toEqual(["HONEYPOT"]);
      expect(out.fullPrice).toBeUndefined();
      expect(out.holderAccess).toBeUndefined();
      expect(fetchMock.mock.calls[0][0]).toContain(`/token-check/lite?token=${TOKEN}`);
    });

    it("reports the daily limit", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 429,
        json: jest.fn().mockResolvedValue({}),
      });
      expect(await provider.checkTokenSafety({ tokenAddress: TOKEN })).toContain(
        "daily free limit",
      );
    });
  });

  describe("checkCounterparty", () => {
    it("encodes the query", async () => {
      fetchMock.mockResolvedValue(ok({ verdict: "UNPROVEN", recommendation: "pay-small" }));
      const out = JSON.parse(
        await provider.checkCounterparty({ query: "https://api.example.com/x?y=1" }),
      );
      expect(out.verdict).toBe("UNPROVEN");
      expect(fetchMock.mock.calls[0][0]).toContain(
        encodeURIComponent("https://api.example.com/x?y=1"),
      );
    });
  });

  describe("guardedSwap", () => {
    const base = {
      tokenAddress: TOKEN,
      side: "buy" as const,
      payWith: null,
      amount: "0.01",
      slippageBps: null,
      acceptRisk: null,
    };
    const tx = (value: string, to = ROUTER) => ({ to, data: "0xabcd", value, from: TAKER });

    it("validates the schema", () => {
      expect(GuardedSwapSchema.safeParse(base).success).toBe(true);
      expect(GuardedSwapSchema.safeParse({ ...base, amount: "-1" }).success).toBe(false);
      expect(GuardedSwapSchema.safeParse({ ...base, side: "short" }).success).toBe(false);
    });

    it("sends nothing on BLOCK", async () => {
      fetchMock.mockResolvedValue(ok({ decision: "BLOCK", reason: "DANGER", transaction: null }));
      const out = await provider.guardedSwap(wallet, base);
      expect(out).toContain("No swap sent");
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
    });

    it("sends an allowed ETH buy with the exact value", async () => {
      fetchMock.mockResolvedValue(
        ok({ decision: "ALLOW", transaction: tx("10000000000000000"), approval: null }),
      );
      const out = await provider.guardedSwap(wallet, base);
      expect(out).toContain("Swap sent");
      expect(wallet.sendTransaction).toHaveBeenCalledWith({
        to: ROUTER,
        data: "0xabcd",
        value: 10000000000000000n,
      });
      const url = fetchMock.mock.calls[0][0] as string;
      expect(url).toContain("amount=10000000000000000");
      expect(url).toContain(`taker=${TAKER}`);
    });

    it("refuses a router that is not on the allowlist", async () => {
      fetchMock.mockResolvedValue(
        ok({ decision: "ALLOW", transaction: tx("10000000000000000", TAKER) }),
      );
      expect(await provider.guardedSwap(wallet, base)).toContain("not on the allowlist");
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
    });

    it("refuses a value that does not match the request", async () => {
      fetchMock.mockResolvedValue(ok({ decision: "ALLOW", transaction: tx("20000000000000000") }));
      expect(await provider.guardedSwap(wallet, base)).toContain("does not match");
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
    });

    it("sends an exact USDC approval, then the swap", async () => {
      const data = encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [ROUTER, 20000000n],
      });
      fetchMock.mockResolvedValue(
        ok({ decision: "ALLOW", transaction: tx("0"), approval: { to: USDC, data } }),
      );
      const out = await provider.guardedSwap(wallet, { ...base, payWith: "USDC", amount: "20" });
      expect(out).toContain("Swap sent");
      expect(wallet.sendTransaction).toHaveBeenCalledTimes(2);
      expect(wallet.sendTransaction.mock.calls[0][0]).toEqual({ to: USDC, data });
    });

    it("refuses an unlimited approval", async () => {
      const data = encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [ROUTER, 2n ** 256n - 1n],
      });
      fetchMock.mockResolvedValue(
        ok({ decision: "ALLOW", transaction: tx("0"), approval: { to: USDC, data } }),
      );
      expect(
        await provider.guardedSwap(wallet, { ...base, payWith: "USDC", amount: "20" }),
      ).toContain("exact-amount");
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
    });

    it("reads token decimals when selling", async () => {
      wallet.readContract.mockResolvedValue(6);
      const data = encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [ROUTER, 1500000000n],
      });
      fetchMock.mockResolvedValue(
        ok({ decision: "ALLOW", transaction: tx("0"), approval: { to: TOKEN, data } }),
      );
      const out = await provider.guardedSwap(wallet, { ...base, side: "sell", amount: "1500" });
      expect(out).toContain("Swap sent");
      expect(fetchMock.mock.calls[0][0]).toContain("amount=1500000000");
    });

    it("reports API errors without sending", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 400,
        json: jest.fn().mockResolvedValue({ error: "bad token" }),
      });
      expect(await provider.guardedSwap(wallet, base)).toContain("bad token");
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
    });
  });
});
