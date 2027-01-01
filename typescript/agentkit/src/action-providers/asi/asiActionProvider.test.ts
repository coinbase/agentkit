import { createPublicClient, decodeFunctionData, http, toCoinType } from "viem";
import { asiActionProvider, asiCoinType, normalizeAsiName } from "./asiActionProvider";
import {
  ASI_CONTROLLER_ABI,
  ASI_DEFAULT_REVERSE_REGISTRAR,
  ASI_REGISTRAR_CONTROLLER,
  ASI_RESOLVER_ABI,
  ASI_REVERSE_REGISTRAR_ABI,
  ASI_UNIVERSAL_RESOLVER,
  COIN_TYPE_DEFAULT_EVM,
  DEFAULT_MAINNET_RPC_URL,
  MAINNET_RPC_TIMEOUT_MS,
  SECONDS_PER_YEAR,
} from "./constants";
import { CheckAsiNameSchema, RegisterAsiNameSchema, ResolveAsiNameSchema } from "./schemas";
import { EvmWalletProvider } from "../../wallet-providers";

jest.mock("viem", () => ({
  ...jest.requireActual("viem"),
  createPublicClient: jest.fn(),
  http: jest.fn(),
}));

const WALLET = "0x0104c88Ea4f55c26df89F5cd3eC62F3C8288D69b";
const OTHER = "0x000000000000000000000000000000000000bEEF";

const mainnet = { protocolFamily: "evm", networkId: "ethereum-mainnet", chainId: "1" };
const base = { protocolFamily: "evm", networkId: "base-mainnet", chainId: "8453" };

describe("asi action provider", () => {
  let client: Record<string, jest.Mock>;
  let wallet: jest.Mocked<EvmWalletProvider>;
  const provider = asiActionProvider({ pollIntervalMs: 1 });

  beforeEach(() => {
    client = {
      getEnsAddress: jest.fn(),
      getEnsName: jest.fn(),
      readContract: jest.fn(),
      getBalance: jest.fn().mockResolvedValue(10n ** 18n),
      getBlock: jest.fn(),
    };
    (createPublicClient as jest.Mock).mockReturnValue(client);
    wallet = {
      getAddress: jest.fn().mockReturnValue(WALLET),
      getNetwork: jest.fn().mockReturnValue(mainnet),
      getPublicClient: jest.fn().mockReturnValue(client),
      sendTransaction: jest.fn(),
      waitForTransactionReceipt: jest.fn(),
    } as unknown as jest.Mocked<EvmWalletProvider>;
  });

  describe("schemas and helpers", () => {
    it("parses valid input and rejects bad years", () => {
      expect(ResolveAsiNameSchema.safeParse({ name: "x402.asi", chainId: null }).success).toBe(
        true,
      );
      expect(CheckAsiNameSchema.safeParse({ name: "x402", years: 2 }).success).toBe(true);
      expect(RegisterAsiNameSchema.safeParse({ name: "x402", years: 11 }).success).toBe(false);
      expect(RegisterAsiNameSchema.safeParse({}).success).toBe(false);
    });

    it("normalizes names and refuses other suffixes", () => {
      expect(normalizeAsiName(" X402.ASI ")).toBe("x402.asi");
      expect(normalizeAsiName("myagent")).toBe("myagent.asi");
      expect(() => normalizeAsiName("vitalik.eth")).toThrow(/not a \.asi name/);
      expect(() => normalizeAsiName("asi")).toThrow();
    });

    it("uses coin type 60 on Ethereum and ENSIP-11 elsewhere", () => {
      expect(asiCoinType(1)).toBe(60n);
      expect(asiCoinType(8453)).toBe(toCoinType(8453));
    });

    it("supports EVM networks only", () => {
      expect(provider.supportsNetwork(base)).toBe(true);
      expect(provider.supportsNetwork({ protocolFamily: "svm", networkId: "solana-mainnet" })).toBe(
        false,
      );
    });
  });

  describe("mainnet RPC", () => {
    it("accepts only https URLs, and keeps the URL out of the error", () => {
      expect(() => asiActionProvider({ mainnetRpcUrl: "https://rpc.example/key" })).not.toThrow();
      for (const mainnetRpcUrl of [
        "http://rpc.example/secret",
        "http://169.254.169.254/secret",
        "file:///secret",
        "ws://rpc.example/secret",
        "rpc.example/secret",
        "",
      ]) {
        expect(() => asiActionProvider({ mainnetRpcUrl })).toThrow(
          /^asiActionProvider: mainnetRpcUrl must be a valid https:\/\/ URL\.$/,
        );
      }
    });

    it.each([
      ["the default RPC", undefined, DEFAULT_MAINNET_RPC_URL],
      ["a configured RPC", "https://rpc.example/key", "https://rpc.example/key"],
    ])("sets a timeout and refuses redirects on %s", async (_, mainnetRpcUrl, expected) => {
      (http as jest.Mock).mockClear();
      wallet.getNetwork.mockReturnValue(base);
      client.getEnsAddress.mockResolvedValue(WALLET);
      await asiActionProvider({ mainnetRpcUrl }).resolveName(wallet, {
        name: "x402",
        chainId: null,
      });
      expect(http).toHaveBeenCalledWith(expected, {
        timeout: MAINNET_RPC_TIMEOUT_MS,
        fetchOptions: { redirect: "error" },
      });
    });
  });

  describe("resolve_asi_name", () => {
    it("resolves on Ethereum through the .asi UniversalResolver", async () => {
      client.getEnsAddress.mockResolvedValue(WALLET.toLowerCase());
      const res = await provider.resolveName(wallet, { name: "x402.asi", chainId: null });
      expect(client.getEnsAddress).toHaveBeenCalledWith({
        name: "x402.asi",
        coinType: 60n,
        universalResolverAddress: ASI_UNIVERSAL_RESOLVER,
      });
      expect(res).toBe(`x402.asi resolves to ${WALLET} on chain 1.`);
    });

    it("from a Base wallet, reads mainnet over a public RPC with Base's coin type", async () => {
      wallet.getNetwork.mockReturnValue(base);
      client.getEnsAddress.mockResolvedValue(WALLET);
      const res = await provider.resolveName(wallet, { name: "x402", chainId: null });
      expect(createPublicClient).toHaveBeenCalled();
      expect(wallet.getPublicClient).not.toHaveBeenCalled();
      expect(client.getEnsAddress.mock.calls[0][0].coinType).toBe(toCoinType(8453));
      expect(res).toContain("on chain 8453");
    });

    it("reports names without an address, and refuses non-.asi names", async () => {
      client.getEnsAddress.mockResolvedValue(null);
      expect(await provider.resolveName(wallet, { name: "nobody.asi", chainId: 10 })).toContain(
        "has no address for chain 10",
      );
      expect(await provider.resolveName(wallet, { name: "vitalik.eth", chainId: null })).toMatch(
        /^Error/,
      );
      expect(client.getEnsAddress).toHaveBeenCalledTimes(1);
    });
  });

  describe("get_asi_name", () => {
    it("returns the primary name, stripped of control characters", async () => {
      client.getEnsName.mockResolvedValue("x402‮.asi");
      const res = await provider.getName(wallet, { address: null });
      expect(client.getEnsName).toHaveBeenCalledWith({
        address: WALLET,
        coinType: 60n,
        universalResolverAddress: ASI_UNIVERSAL_RESOLVER,
      });
      expect(res).toBe(`The .asi primary name of ${WALLET} on chain 1 is x402.asi.`);
    });

    it("handles no primary name and invalid addresses", async () => {
      client.getEnsName.mockResolvedValue(null);
      expect(await provider.getName(wallet, { address: OTHER })).toContain(
        "has no .asi primary name",
      );
      expect(await provider.getName(wallet, { address: "0x123" })).toMatch(/not an address/);
    });
  });

  describe("check_asi_name", () => {
    const answer = (available: boolean, premium = 0n) =>
      client.readContract.mockImplementation(async ({ functionName }) =>
        functionName === "available" ? available : { base: 2n * 10n ** 15n, premium },
      );

    it("reports availability and price", async () => {
      answer(true);
      const res = await provider.checkName(wallet, { name: "newagent", years: 2 });
      expect(client.readContract).toHaveBeenCalledWith(
        expect.objectContaining({
          functionName: "rentPrice",
          args: ["newagent", 2n * SECONDS_PER_YEAR],
        }),
      );
      expect(res).toBe(
        "newagent.asi is available. Price for 2 year(s): 0.002 ETH, paid on Ethereum mainnet, plus gas.",
      );
    });

    it("reports taken names and premiums", async () => {
      answer(false);
      expect(await provider.checkName(wallet, { name: "x402", years: null })).toContain(
        "not available",
      );
      answer(true, 10n ** 15n);
      expect(await provider.checkName(wallet, { name: "x402", years: null })).toContain(
        "expiry premium",
      );
    });
  });

  describe("register_asi_name", () => {
    const setup = (opts: { available?: boolean; balance?: bigint } = {}) => {
      client.readContract.mockImplementation(async ({ functionName }) => {
        if (functionName === "available") return opts.available ?? true;
        if (functionName === "rentPrice") return { base: 10n ** 15n, premium: 0n };
        if (functionName === "makeCommitment") return `0x${"ab".repeat(32)}`;
        if (functionName === "minCommitmentAge") return 60n;
        throw new Error(functionName);
      });
      client.getBalance.mockResolvedValue(opts.balance ?? 10n ** 18n);
      client.getBlock.mockImplementation(async (args?: { blockNumber?: bigint }) => ({
        timestamp: args?.blockNumber ? 1_000n : 1_100n,
      }));
      wallet.sendTransaction.mockResolvedValueOnce("0xc0").mockResolvedValueOnce("0xre");
      wallet.waitForTransactionReceipt.mockResolvedValue({ status: "success", blockNumber: 5n });
    };

    it("commits, waits for the commitment age, then registers with a 3% ETH buffer", async () => {
      setup();
      const res = await provider.registerName(wallet, { name: "newagent", years: 1 });
      expect(res).toContain("Registered newagent.asi for 1 year(s)");

      const [commit, register] = wallet.sendTransaction.mock.calls.map(c => c[0]);
      expect(commit.to).toBe(ASI_REGISTRAR_CONTROLLER);
      expect(decodeFunctionData({ abi: ASI_CONTROLLER_ABI, data: commit.data! }).functionName).toBe(
        "commit",
      );

      expect(register.to).toBe(ASI_REGISTRAR_CONTROLLER);
      expect(register.value).toBe((10n ** 15n * 103n) / 100n);
      const decoded = decodeFunctionData({ abi: ASI_CONTROLLER_ABI, data: register.data! });
      if (decoded.functionName !== "register") throw new Error("expected a register call");
      const reg = decoded.args[0];
      expect(reg.label).toBe("newagent");
      expect(reg.owner).toBe(WALLET);
      expect(reg.duration).toBe(SECONDS_PER_YEAR);
      const setAddr = decodeFunctionData({ abi: ASI_RESOLVER_ABI, data: reg.data[0] });
      expect(setAddr.args[1]).toBe(COIN_TYPE_DEFAULT_EVM);
      expect(setAddr.args[2]).toBe(WALLET.toLowerCase()); // stored as raw address bytes
    });

    it("waits until the chain passes the commitment age", async () => {
      setup();
      let latest = 1_000n;
      client.getBlock.mockImplementation(async (args?: { blockNumber?: bigint }) => {
        if (args?.blockNumber) return { timestamp: 1_000n };
        latest += 30n;
        return { timestamp: latest };
      });
      await provider.registerName(wallet, { name: "newagent", years: null });
      expect(client.getBlock.mock.calls.filter(c => !c[0]).length).toBe(3); // 1030, 1060, 1090 >= 1061
    });

    it("refuses off mainnet, taken names, low balances and subnames", async () => {
      wallet.getNetwork.mockReturnValue(base);
      expect(await provider.registerName(wallet, { name: "a-name", years: 1 })).toMatch(
        /Ethereum mainnet/,
      );
      wallet.getNetwork.mockReturnValue(mainnet);

      setup({ available: false });
      expect(await provider.registerName(wallet, { name: "x402", years: 1 })).toContain(
        "not available",
      );

      setup({ balance: 1n });
      expect(await provider.registerName(wallet, { name: "newagent", years: 1 })).toMatch(
        /needs about/,
      );

      setup();
      expect(await provider.registerName(wallet, { name: "sub.newagent.asi", years: 1 })).toMatch(
        /second-level/,
      );
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
    });

    it("reports a reverted commit without registering", async () => {
      setup();
      wallet.waitForTransactionReceipt.mockResolvedValue({ status: "reverted", blockNumber: 5n });
      expect(await provider.registerName(wallet, { name: "newagent", years: 1 })).toMatch(
        /commit transaction .* reverted/,
      );
      expect(wallet.sendTransaction).toHaveBeenCalledTimes(1);
    });
  });

  describe("set_asi_primary_name", () => {
    it("sets the primary name when the name resolves back to the wallet", async () => {
      client.getEnsAddress.mockResolvedValue(WALLET);
      wallet.sendTransaction.mockResolvedValue("0xab");
      wallet.waitForTransactionReceipt.mockResolvedValue({ status: "success" });
      const res = await provider.setPrimaryName(wallet, { name: "x402" });
      const tx = wallet.sendTransaction.mock.calls[0][0];
      expect(tx.to).toBe(ASI_DEFAULT_REVERSE_REGISTRAR);
      expect(decodeFunctionData({ abi: ASI_REVERSE_REGISTRAR_ABI, data: tx.data! }).args).toEqual([
        "x402.asi",
      ]);
      expect(res).toContain("is now the primary name");
    });

    it("refuses a name that does not resolve to the wallet", async () => {
      client.getEnsAddress.mockResolvedValue(OTHER);
      expect(await provider.setPrimaryName(wallet, { name: "x402" })).toMatch(/must point back/);
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
    });
  });
});
