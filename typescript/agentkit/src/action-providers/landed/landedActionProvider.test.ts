import { decodeFunctionData, erc20Abi } from "viem";
import { EvmWalletProvider } from "../../wallet-providers";
import { LandedActionProvider, landedActionProvider } from "./landedActionProvider";
import { LANDED_MAX_RESPONSE_BYTES } from "./constants";
import { GetCheapestSwapQuoteSchema, SwapOrBridgeSchema } from "./schemas";

const WALLET = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const RECIPIENT = "0x2222222222222222222222222222222222222222";
const DEPOSIT = "0xC62177D313e173c1c576Ab7fE586436329d6D16E";
const USDC_BASE = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const RELAY = "0x4cd00e387622c35bddb9b4c962c136462338bc31";

const ASSETS = [
  { key: "ETH:base", symbol: "ETH", chain: "base", decimals: 18, contract: null, addrKind: "evm" },
  {
    key: "USDC:base",
    symbol: "USDC",
    chain: "base",
    decimals: 6,
    contract: USDC_BASE,
    addrKind: "evm",
  },
  {
    key: "USDC:arb",
    symbol: "USDC",
    chain: "arb",
    decimals: 6,
    contract: "0xaf88d065e77c8cc2239327c5edb3a432268e5831",
    addrKind: "evm",
  },
  { key: "SOL:sol", symbol: "SOL", chain: "sol", decimals: 9, contract: null, addrKind: "sol" },
];

const baseQuote = {
  from: "USDC:base",
  to: "USDC:arb",
  amountIn: 25,
  amountOut: 24.975737,
  minAmountOut: 24.476223,
  amountInExact: "25.0",
  allInBps: 9.99,
  originGasUsd: 0.0007,
  timeEstimateSec: 1,
};

// Relay puts the transaction on the step itself.
const relayQuote = {
  ...baseQuote,
  provider: "relay",
  executable: true,
  execution: "sign_steps",
  steps: [
    {
      id: "approve",
      kind: "transaction",
      status: "incomplete",
      data: {
        from: WALLET,
        to: USDC_BASE,
        data: "0x095ea7b3",
        value: "0",
        chainId: 8453,
        gas: "73128",
        maxFeePerGas: "6500000",
      },
    },
    {
      id: "deposit",
      kind: "transaction",
      status: "incomplete",
      data: { from: WALLET, to: RELAY, data: "0xe8017952", value: "0", chainId: 8453 },
    },
  ],
  trackingId: "0x1797",
};

// Circle lists them in items, and leaves the deposit hash to fill in.
const circleQuote = {
  ...baseQuote,
  provider: "circle",
  executable: true,
  execution: "sign_steps",
  steps: [
    {
      id: "approve",
      kind: "transaction",
      items: [
        {
          status: "incomplete",
          data: { from: WALLET, to: USDC_BASE, data: "0x095ea7b3", value: "0", chainId: 8453 },
        },
      ],
    },
    {
      id: "deposit",
      kind: "transaction",
      items: [
        {
          status: "incomplete",
          data: { from: WALLET, to: RELAY, data: "0x779b432d", value: "0", chainId: 8453 },
        },
      ],
    },
  ],
  trackingId: "6:{txHash}",
};

const nearQuote = {
  ...baseQuote,
  provider: "near",
  amountOut: 24.989,
  minAmountOut: 24.864,
  executable: true,
  execution: "send_to_address",
  depositAddress: DEPOSIT,
  trackingId: DEPOSIT,
  deadline: "2026-12-14T21:08:43.801Z",
};

const order = {
  orderId: "7f1c1f0e-1111-4c4c-8888-123456789abc",
  provider: "near",
  from: "USDC:base",
  to: "USDC:arb",
  amountIn: 25,
  amountInExact: "25.0",
  amountOut: 24.989,
  minAmountOut: 24.864,
  depositAddress: DEPOSIT,
  depositMemo: null,
  recipient: RECIPIENT,
  refundTo: WALLET,
  state: "pending",
  final: false,
  originTxs: [],
  destinationTxs: [],
  deliveredOut: null,
  refunded: null,
  deadline: "2026-12-14T21:08:43.801Z",
};

type Route = { status?: number; body: unknown };

const ok = (data: unknown, code = 200): Route => ({
  status: code,
  body: { code, message: "ok", data },
});

/**
 * Answers fetch calls by method and path, and records them.
 *
 * @param routes - Responses keyed by "METHOD /path".
 * @returns The fetch mock.
 */
function mockApi(routes: Record<string, Route>) {
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(url);
    const key = `${init?.method ?? "GET"} ${pathname.replace("/api/v1", "")}`;
    const route = routes[key];
    if (!route) throw new Error(`Unexpected request ${key}`);
    const status = route.status ?? 200;
    return new Response(JSON.stringify(route.body), { status });
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

const quoteResult = (best: unknown, quotes: unknown[] = [best]) =>
  ok({ quotes, errors: [], best, warnings: [] }, 201);

/**
 * Finds the JSON body of the first call to a path.
 *
 * @param fetchMock - The fetch mock.
 * @param path - The path to look for.
 * @returns The parsed body.
 */
function bodyOf(fetchMock: jest.Mock, path: string) {
  const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith(path));
  return JSON.parse(call![1].body);
}

const swapArgs = {
  fromToken: "USDC",
  toToken: "USDC",
  toNetwork: "arbitrum-mainnet",
  amount: "25",
  recipient: RECIPIENT,
  minAmountOut: null,
  slippageBps: null,
  depositOnly: false,
  idempotencyKey: null,
};

describe("Landed schemas", () => {
  it("accepts a quote with nullable fields left null", () => {
    const result = GetCheapestSwapQuoteSchema.safeParse({
      fromToken: "USDC",
      fromNetwork: null,
      toToken: "SOL",
      toNetwork: "sol",
      amount: "25",
      depositOnly: null,
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.depositOnly).toBe(false);
  });

  it("rejects amounts that are not whole-unit numbers", () => {
    expect(SwapOrBridgeSchema.safeParse({ ...swapArgs, amount: "-1" }).success).toBe(false);
    expect(SwapOrBridgeSchema.safeParse({ ...swapArgs, amount: "1e6" }).success).toBe(false);
  });

  it("keeps slippage inside what Landed accepts", () => {
    expect(SwapOrBridgeSchema.safeParse({ ...swapArgs, slippageBps: 0 }).success).toBe(false);
    expect(SwapOrBridgeSchema.safeParse({ ...swapArgs, slippageBps: 1001 }).success).toBe(false);
    expect(SwapOrBridgeSchema.safeParse({ ...swapArgs, slippageBps: 50 }).success).toBe(true);
  });

  it("requires a recipient", () => {
    const { recipient: _recipient, ...rest } = swapArgs;
    expect(SwapOrBridgeSchema.safeParse(rest).success).toBe(false);
  });
});

describe("LandedActionProvider", () => {
  let provider: LandedActionProvider;
  let wallet: jest.Mocked<EvmWalletProvider>;
  let hashes: number;

  beforeEach(() => {
    delete process.env.LANDED_API_KEY;
    provider = landedActionProvider();
    hashes = 0;
    wallet = {
      getAddress: jest.fn().mockReturnValue(WALLET),
      getNetwork: jest.fn().mockReturnValue({
        protocolFamily: "evm",
        networkId: "base-mainnet",
        chainId: "8453",
      }),
      sendTransaction: jest.fn(async () => `0x${(++hashes).toString(16).padStart(64, "0")}`),
      waitForTransactionReceipt: jest.fn(async (hash: string) => ({
        status: "success",
        transactionHash: hash,
      })),
    } as unknown as jest.Mocked<EvmWalletProvider>;
  });

  describe("supportsNetwork", () => {
    it("supports the EVM mainnets Landed sends from", () => {
      expect(provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-mainnet" })).toBe(
        true,
      );
      expect(
        provider.supportsNetwork({ protocolFamily: "evm", networkId: "arbitrum-mainnet" }),
      ).toBe(true);
    });

    it("does not support testnets or other families", () => {
      expect(provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-sepolia" })).toBe(
        false,
      );
      expect(provider.supportsNetwork({ protocolFamily: "svm", networkId: "solana-mainnet" })).toBe(
        false,
      );
    });
  });

  it("works without an API key and sends one when configured", async () => {
    const fetchMock = mockApi({ "GET /swap/assets": ok(ASSETS) });
    await provider.getSwapStatus({ orderId: null, provider: null, trackingId: null });
    expect(fetchMock).not.toHaveBeenCalled();

    process.env.LANDED_API_KEY = "env-key";
    const keyed = landedActionProvider();
    mockApi({
      "GET /swap/assets": ok(ASSETS),
      "POST /swap/quotes": quoteResult(nearQuote),
    });
    await keyed.getCheapestSwapQuote(wallet, {
      fromToken: "USDC",
      fromNetwork: null,
      toToken: "USDC",
      toNetwork: "arbitrum-mainnet",
      amount: "25",
      depositOnly: false,
    });
    const headers = (global.fetch as jest.Mock).mock.calls[0][1].headers;
    expect(headers["x-api-key"]).toBe("env-key");
  });

  describe("requests", () => {
    const status = { orderId: null, provider: "near", trackingId: DEPOSIT };

    it.each([
      "http://api.landedfx.com/api/v1",
      "ftp://api.landedfx.com",
      "api.landedfx.com",
      "//x",
    ])("rejects the base URL %s", baseUrl => {
      expect(() => landedActionProvider({ baseUrl })).toThrow("must be a valid https URL");
    });

    it("accepts an https base URL, with or without a trailing slash", async () => {
      const fetchMock = mockApi({ "GET /swap/status": ok({}) });
      await landedActionProvider({ baseUrl: "https://example.com/api/v1/" }).getSwapStatus(status);
      expect(String(fetchMock.mock.calls[0][0])).toMatch(
        /^https:\/\/example\.com\/api\/v1\/swap\/status\?/,
      );
    });

    it("refuses redirects", async () => {
      const fetchMock = mockApi({ "GET /swap/status": ok({}) });
      await provider.getSwapStatus(status);
      expect(fetchMock.mock.calls[0][1]?.redirect).toBe("error");
    });

    it("stops reading a response that is too large", async () => {
      const chunk = new Uint8Array(LANDED_MAX_RESPONSE_BYTES / 4);
      let sent = 0;
      const cancel = jest.fn();
      const endless = new ReadableStream<Uint8Array>({
        pull: controller => {
          sent++;
          controller.enqueue(chunk);
        },
        cancel,
      });
      global.fetch = jest.fn(async () => new Response(endless)) as unknown as typeof fetch;

      const response = JSON.parse(await provider.getSwapStatus(status));

      expect(response).toMatchObject({ success: false, reason: "RESPONSE_TOO_LARGE" });
      expect(cancel).toHaveBeenCalled();
      expect(sent).toBeLessThan(10);
    });
  });

  describe("getCheapestSwapQuote", () => {
    const args = {
      fromToken: "USDC",
      fromNetwork: null,
      toToken: "USDC",
      toNetwork: "arbitrum-mainnet",
      amount: "25",
      depositOnly: false,
    };

    it("prices the route from the wallet's network and returns the best and alternatives", async () => {
      const fetchMock = mockApi({
        "GET /swap/assets": ok(ASSETS),
        "POST /swap/quotes": quoteResult(nearQuote, [nearQuote, relayQuote]),
      });

      const response = JSON.parse(await provider.getCheapestSwapQuote(wallet, args));

      expect(bodyOf(fetchMock, "/swap/quotes")).toEqual({
        from: "USDC:base",
        to: "USDC:arb",
        amount: "25",
      });
      expect(response.success).toBe(true);
      expect(response.best).toMatchObject({ provider: "near", amountOut: 24.989 });
      expect(response.alternatives).toEqual([expect.objectContaining({ provider: "relay" })]);
    });

    it("takes Landed chain ids and contract addresses", async () => {
      const fetchMock = mockApi({
        "GET /swap/assets": ok(ASSETS),
        "POST /swap/quotes": quoteResult({ ...nearQuote, to: "SOL:sol" }),
      });

      await provider.getCheapestSwapQuote(wallet, {
        ...args,
        fromToken: USDC_BASE.toUpperCase().replace("0X", "0x"),
        toToken: "sol",
        toNetwork: "sol",
      });

      expect(bodyOf(fetchMock, "/swap/quotes")).toMatchObject({ from: "USDC:base", to: "SOL:sol" });
    });

    it("keeps the asset list between calls", async () => {
      const fetchMock = mockApi({
        "GET /swap/assets": ok(ASSETS),
        "POST /swap/quotes": quoteResult(nearQuote),
      });

      await provider.getCheapestSwapQuote(wallet, args);
      await provider.getCheapestSwapQuote(wallet, args);

      const assetCalls = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/assets"));
      expect(assetCalls).toHaveLength(1);
    });

    it("explains an unknown network or token", async () => {
      mockApi({ "GET /swap/assets": ok(ASSETS) });

      const network = JSON.parse(
        await provider.getCheapestSwapQuote(wallet, { ...args, toNetwork: "dogechain" }),
      );
      expect(network.success).toBe(false);
      expect(network.error).toContain("'dogechain'");

      const token = JSON.parse(
        await provider.getCheapestSwapQuote(wallet, { ...args, toToken: "PEPE" }),
      );
      expect(token.success).toBe(false);
      expect(token.error).toContain("Available there: USDC");
    });

    it("reports when no provider has a price", async () => {
      mockApi({
        "GET /swap/assets": ok(ASSETS),
        "POST /swap/quotes": ok(
          {
            quotes: [],
            errors: [{ provider: "relay", message: "no route​‮" }],
            best: null,
          },
          201,
        ),
      });

      const response = JSON.parse(await provider.getCheapestSwapQuote(wallet, args));

      expect(response).toMatchObject({ success: false, reason: "NO_ROUTE" });
      expect(response.providerErrors).toEqual([{ provider: "relay", error: "no route" }]);
    });

    it("passes on the API's reason", async () => {
      mockApi({
        "GET /swap/assets": ok(ASSETS),
        "POST /swap/quotes": {
          status: 429,
          body: { code: 429, message: "Slow down", reason: "RATE_LIMITED" },
        },
      });

      const response = JSON.parse(await provider.getCheapestSwapQuote(wallet, args));

      expect(response).toMatchObject({ success: false, reason: "RATE_LIMITED" });
      expect(response.error).toContain("Slow down");
    });
  });

  describe("swapOrBridge", () => {
    it("asks for an executable quote for this wallet", async () => {
      const fetchMock = mockApi({
        "GET /swap/assets": ok(ASSETS),
        "POST /swap/quotes": quoteResult(relayQuote),
      });

      await provider.swapOrBridge(wallet, { ...swapArgs, slippageBps: 50 });

      expect(bodyOf(fetchMock, "/swap/quotes")).toEqual({
        from: "USDC:base",
        to: "USDC:arb",
        amount: "25",
        executable: true,
        user: WALLET,
        recipient: RECIPIENT,
        refundTo: WALLET,
        slippageBps: 50,
      });
    });

    it("signs steps carried on the step, sending only what the transaction does", async () => {
      mockApi({ "GET /swap/assets": ok(ASSETS), "POST /swap/quotes": quoteResult(relayQuote) });

      const response = JSON.parse(await provider.swapOrBridge(wallet, swapArgs));

      expect(wallet.sendTransaction).toHaveBeenCalledTimes(2);
      expect(wallet.sendTransaction).toHaveBeenNthCalledWith(1, {
        to: USDC_BASE,
        data: "0x095ea7b3",
        value: 0n,
      });
      expect(wallet.sendTransaction).toHaveBeenNthCalledWith(2, {
        to: RELAY,
        data: "0xe8017952",
        value: 0n,
      });
      expect(response).toMatchObject({
        success: true,
        provider: "relay",
        trackingId: "0x1797",
        expectedAmountOut: 24.975737,
      });
      expect(response.transactionHashes).toHaveLength(2);
    });

    it("signs steps listed in items and fills the deposit hash into the trackingId", async () => {
      mockApi({ "GET /swap/assets": ok(ASSETS), "POST /swap/quotes": quoteResult(circleQuote) });
      const onchain = `0x${"ab".repeat(32)}`;
      wallet.waitForTransactionReceipt.mockImplementation(async (hash: string) => ({
        status: "complete",
        transactionHash: hash.endsWith("2") ? onchain : hash,
      }));

      const response = JSON.parse(await provider.swapOrBridge(wallet, swapArgs));

      expect(wallet.sendTransaction).toHaveBeenCalledTimes(2);
      expect(response.trackingId).toBe(`6:${onchain}`);
    });

    it("skips steps that are already complete", async () => {
      const done = {
        ...relayQuote,
        steps: [{ ...relayQuote.steps[0], status: "complete" }, relayQuote.steps[1]],
      };
      mockApi({ "GET /swap/assets": ok(ASSETS), "POST /swap/quotes": quoteResult(done) });

      await provider.swapOrBridge(wallet, swapArgs);

      expect(wallet.sendTransaction).toHaveBeenCalledTimes(1);
    });

    it.each([
      [
        "a step on another network",
        { ...relayQuote.steps[1], data: { ...relayQuote.steps[1].data, chainId: 1 } },
        "different network",
      ],
      [
        "a step for another wallet",
        { ...relayQuote.steps[1], data: { ...relayQuote.steps[1].data, from: RECIPIENT } },
        "different wallet",
      ],
      ["a signature step", { id: "permit", kind: "signature", items: [] }, "'signature'"],
    ])("sends nothing when the quote has %s", async (_name, badStep, message) => {
      const quote = { ...relayQuote, steps: [relayQuote.steps[0], badStep] };
      mockApi({ "GET /swap/assets": ok(ASSETS), "POST /swap/quotes": quoteResult(quote) });

      const response = JSON.parse(await provider.swapOrBridge(wallet, swapArgs));

      expect(response.success).toBe(false);
      expect(response.error).toContain(message);
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
    });

    it("sends nothing when less than minAmountOut would arrive", async () => {
      mockApi({ "GET /swap/assets": ok(ASSETS), "POST /swap/quotes": quoteResult(relayQuote) });

      const response = JSON.parse(
        await provider.swapOrBridge(wallet, { ...swapArgs, minAmountOut: "24.9" }),
      );

      expect(response).toMatchObject({ success: false, reason: "BELOW_MIN_AMOUNT_OUT" });
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
    });

    it("refuses two-step routes", async () => {
      const via = { ...relayQuote, via: { asset: "USDC:base", provider: "near" } };
      mockApi({ "GET /swap/assets": ok(ASSETS), "POST /swap/quotes": quoteResult(via) });

      const response = JSON.parse(await provider.swapOrBridge(wallet, swapArgs));

      expect(response).toMatchObject({ success: false, reason: "TWO_STEP_ROUTE" });
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
    });

    it("refuses a quote for a different route", async () => {
      const other = { ...relayQuote, to: "SOL:sol" };
      mockApi({ "GET /swap/assets": ok(ASSETS), "POST /swap/quotes": quoteResult(other) });

      const response = JSON.parse(await provider.swapOrBridge(wallet, swapArgs));

      expect(response).toMatchObject({ success: false, reason: "UNEXPECTED_QUOTE" });
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
    });

    it("reports every transaction sent when a later one reverts, and allows a retry", async () => {
      mockApi({ "GET /swap/assets": ok(ASSETS), "POST /swap/quotes": quoteResult(relayQuote) });
      wallet.waitForTransactionReceipt
        .mockResolvedValueOnce({ status: "success", transactionHash: "0x01" })
        .mockResolvedValueOnce({ status: "reverted", transactionHash: "0x02" });

      const args = { ...swapArgs, idempotencyKey: "pay-1" };
      const response = JSON.parse(await provider.swapOrBridge(wallet, args));

      expect(response.success).toBe(false);
      expect(response.error).toContain("reverted");
      expect(response.transactionHashes).toEqual(["0x01", `0x${"2".padStart(64, "0")}`]);
      expect(response.idempotencyKey).toBe("pay-1");
      expect(response.warning).toContain("safe to retry");

      const retry = JSON.parse(await provider.swapOrBridge(wallet, args));
      expect(retry.success).toBe(true);
      expect(wallet.sendTransaction).toHaveBeenCalledTimes(4);
    });

    it("records a deposit at once and never sends it again when the receipt wait fails", async () => {
      mockApi({ "GET /swap/assets": ok(ASSETS), "POST /swap/quotes": quoteResult(nearQuote) });
      wallet.waitForTransactionReceipt.mockRejectedValueOnce(new Error("timed out"));

      const args = { ...swapArgs, idempotencyKey: "pay-2" };
      const response = JSON.parse(await provider.swapOrBridge(wallet, args));

      expect(response.success).toBe(false);
      expect(response.transactionHashes).toEqual([`0x${"1".padStart(64, "0")}`]);
      expect(response.warning).toContain("may already be on its way");

      const retry = JSON.parse(await provider.swapOrBridge(wallet, args));
      expect(retry).toMatchObject({
        success: true,
        alreadyPaid: true,
        provider: "near",
        trackingId: DEPOSIT,
        transactionHashes: response.transactionHashes,
      });
      expect(wallet.sendTransaction).toHaveBeenCalledTimes(1);
    });

    it("never sends twice for the same idempotency key", async () => {
      mockApi({ "GET /swap/assets": ok(ASSETS), "POST /swap/quotes": quoteResult(nearQuote) });

      const args = { ...swapArgs, idempotencyKey: "pay-3" };
      await provider.swapOrBridge(wallet, args);
      const retry = JSON.parse(await provider.swapOrBridge(wallet, args));

      expect(retry.alreadyPaid).toBe(true);
      expect(wallet.sendTransaction).toHaveBeenCalledTimes(1);
    });

    it("refuses to pay a different amount from the one asked for", async () => {
      const more = { ...nearQuote, amountInExact: "26" };
      mockApi({ "GET /swap/assets": ok(ASSETS), "POST /swap/quotes": quoteResult(more) });

      const response = JSON.parse(await provider.swapOrBridge(wallet, swapArgs));

      expect(response).toMatchObject({ success: false, reason: "AMOUNT_MISMATCH" });
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
    });

    it("pays a deposit address with the exact amount, without an API key", async () => {
      mockApi({ "GET /swap/assets": ok(ASSETS), "POST /swap/quotes": quoteResult(nearQuote) });

      const response = JSON.parse(
        await provider.swapOrBridge(wallet, { ...swapArgs, depositOnly: true }),
      );

      expect(wallet.sendTransaction).toHaveBeenCalledTimes(1);
      const tx = wallet.sendTransaction.mock.calls[0][0];
      expect(tx.to).toBe(USDC_BASE);
      const decoded = decodeFunctionData({ abi: erc20Abi, data: tx.data! });
      expect(decoded.functionName).toBe("transfer");
      expect(decoded.args).toEqual([DEPOSIT, 25_000_000n]);
      expect(response).toMatchObject({
        success: true,
        provider: "near",
        trackingId: DEPOSIT,
        depositAddress: DEPOSIT,
      });
    });

    it("pays a deposit address in the native token with value", async () => {
      const eth = { ...nearQuote, from: "ETH:base", amountInExact: "0.01" };
      mockApi({ "GET /swap/assets": ok(ASSETS), "POST /swap/quotes": quoteResult(eth) });

      await provider.swapOrBridge(wallet, { ...swapArgs, fromToken: "ETH", amount: "0.01" });

      expect(wallet.sendTransaction).toHaveBeenCalledWith({
        to: DEPOSIT,
        value: 10_000_000_000_000_000n,
      });
    });

    it("refuses a deposit that needs a memo", async () => {
      const memo = { ...nearQuote, depositMemo: "12345" };
      mockApi({ "GET /swap/assets": ok(ASSETS), "POST /swap/quotes": quoteResult(memo) });

      const response = JSON.parse(await provider.swapOrBridge(wallet, swapArgs));

      expect(response).toMatchObject({ success: false, reason: "MEMO_REQUIRED" });
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
    });

    describe("with an API key", () => {
      beforeEach(() => {
        provider = landedActionProvider({ apiKey: "test-key" });
      });

      it("makes an order with the idempotency key and pays it", async () => {
        const fetchMock = mockApi({
          "GET /swap/assets": ok(ASSETS),
          "POST /swap/quotes": quoteResult(nearQuote),
          "POST /swap/orders": ok(order, 201),
        });

        const response = JSON.parse(
          await provider.swapOrBridge(wallet, {
            ...swapArgs,
            minAmountOut: "24.8",
            idempotencyKey: "invoice-1042",
          }),
        );

        const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/swap/orders"))!;
        expect(call[1]!.headers).toMatchObject({
          "Idempotency-Key": "invoice-1042",
          "x-api-key": "test-key",
        });
        expect(bodyOf(fetchMock, "/swap/orders")).toEqual({
          from: "USDC:base",
          to: "USDC:arb",
          amount: "25",
          recipient: RECIPIENT,
          refundTo: WALLET,
          minAmountOut: "24.8",
        });
        expect(wallet.sendTransaction).toHaveBeenCalledTimes(1);
        expect(response).toMatchObject({
          success: true,
          orderId: order.orderId,
          idempotencyKey: "invoice-1042",
          depositAddress: DEPOSIT,
        });
      });

      it("makes up an idempotency key when none is given and returns it", async () => {
        mockApi({
          "GET /swap/assets": ok(ASSETS),
          "POST /swap/quotes": quoteResult(nearQuote),
          "POST /swap/orders": ok(order, 201),
        });

        const response = JSON.parse(await provider.swapOrBridge(wallet, swapArgs));

        expect(response.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
      });

      it("never pays an order twice when a retry returns one already paid", async () => {
        mockApi({
          "GET /swap/assets": ok(ASSETS),
          "POST /swap/quotes": quoteResult(nearQuote),
          "POST /swap/orders": ok({ ...order, state: "processing", originTxs: ["0xabc"] }, 201),
        });

        const response = JSON.parse(
          await provider.swapOrBridge(wallet, { ...swapArgs, idempotencyKey: "invoice-1042" }),
        );

        expect(wallet.sendTransaction).not.toHaveBeenCalled();
        expect(response).toMatchObject({ success: true, alreadyPaid: true, state: "processing" });
      });

      it("pays a still-pending order only once when retried before Landed sees the deposit", async () => {
        mockApi({
          "GET /swap/assets": ok(ASSETS),
          "POST /swap/quotes": quoteResult(nearQuote),
          "POST /swap/orders": ok(order, 201),
        });

        const args = { ...swapArgs, idempotencyKey: "invoice-1043" };
        await provider.swapOrBridge(wallet, args);
        const retry = JSON.parse(await provider.swapOrBridge(wallet, args));

        expect(wallet.sendTransaction).toHaveBeenCalledTimes(1);
        expect(retry).toMatchObject({ alreadyPaid: true, orderId: order.orderId });
      });

      it("refuses an order whose amount differs from the one asked for", async () => {
        mockApi({
          "GET /swap/assets": ok(ASSETS),
          "POST /swap/quotes": quoteResult(nearQuote),
          "POST /swap/orders": ok({ ...order, amountInExact: "250" }, 201),
        });

        const response = JSON.parse(await provider.swapOrBridge(wallet, swapArgs));

        expect(response).toMatchObject({
          success: false,
          reason: "AMOUNT_MISMATCH",
          orderId: order.orderId,
        });
        expect(wallet.sendTransaction).not.toHaveBeenCalled();
      });

      it("never pays an order for a different route", async () => {
        mockApi({
          "GET /swap/assets": ok(ASSETS),
          "POST /swap/quotes": quoteResult(nearQuote),
          "POST /swap/orders": ok({ ...order, to: "SOL:sol" }, 201),
        });

        const response = JSON.parse(await provider.swapOrBridge(wallet, swapArgs));

        expect(response).toMatchObject({ success: false, reason: "UNEXPECTED_ORDER" });
        expect(wallet.sendTransaction).not.toHaveBeenCalled();
      });

      it("still signs steps directly when the route has them", async () => {
        const fetchMock = mockApi({
          "GET /swap/assets": ok(ASSETS),
          "POST /swap/quotes": quoteResult(relayQuote),
        });

        const response = JSON.parse(await provider.swapOrBridge(wallet, swapArgs));

        expect(response.success).toBe(true);
        expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/orders"))).toBe(false);
      });
    });
  });

  describe("getSwapStatus", () => {
    it("follows a swap by provider and trackingId", async () => {
      const fetchMock = mockApi({
        "GET /swap/status": ok({
          provider: "near",
          id: DEPOSIT,
          state: "success",
          final: true,
          providerStatus: "SUCCESS",
          originTxs: ["0x01"],
          destinationTxs: ["0x02"],
          received: { amountIn: 25, amountOut: 24.98, refunded: 0 },
        }),
      });

      const response = JSON.parse(
        await provider.getSwapStatus({ orderId: null, provider: "near", trackingId: DEPOSIT }),
      );

      expect(String(fetchMock.mock.calls[0][0])).toContain(`provider=near&id=${DEPOSIT}`);
      expect(response).toMatchObject({
        success: true,
        state: "success",
        final: true,
        amountOut: 24.98,
      });
    });

    it("strips unsafe characters from what the API returns", async () => {
      mockApi({
        "GET /swap/status": ok({
          provider: "ne\u200bar",
          id: "a\u0000b",
          state: "suc\u202ecess",
          final: true,
          originTxs: [],
          destinationTxs: [],
        }),
      });

      const response = JSON.parse(
        await provider.getSwapStatus({ orderId: null, provider: "near", trackingId: "ab" }),
      );

      expect(response).toMatchObject({ provider: "near", trackingId: "ab", state: "success" });
    });

    it("reads an order with an API key", async () => {
      provider = landedActionProvider({ apiKey: "test-key" });
      mockApi({ [`GET /swap/orders/${order.orderId}`]: ok({ ...order, state: "success" }) });

      const response = JSON.parse(
        await provider.getSwapStatus({ orderId: order.orderId, provider: null, trackingId: null }),
      );

      expect(response).toMatchObject({ success: true, orderId: order.orderId, state: "success" });
    });

    it("explains what it needs", async () => {
      mockApi({});

      const noKey = JSON.parse(
        await provider.getSwapStatus({ orderId: order.orderId, provider: null, trackingId: null }),
      );
      expect(noKey.reason).toBe("API_KEY_REQUIRED");

      const placeholder = JSON.parse(
        await provider.getSwapStatus({
          orderId: null,
          provider: "circle",
          trackingId: "6:{txHash}",
        }),
      );
      expect(placeholder.error).toContain("{txHash}");

      const missing = JSON.parse(
        await provider.getSwapStatus({ orderId: null, provider: "near", trackingId: null }),
      );
      expect(missing.reason).toBe("BAD_REQUEST");
    });
  });
});
