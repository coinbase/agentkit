import "reflect-metadata";
import { MAX_RESPONSE_BYTES } from "./response";
import { EvmWalletProvider, WalletProvider } from "../../wallet-providers";
import { SOLANA_MAINNET_NETWORK, SOLANA_DEVNET_NETWORK } from "../../network/svm";
import { Network } from "../../network";
import { txGuardActionProvider, TxGuardActionProviderConfig } from "./txGuardActionProvider";

jest.mock("../../analytics", () => ({
  ...jest.requireActual("../../analytics"),
  sendAnalyticsEvent: jest.fn(),
}));

const FROM = "0x1111111111111111111111111111111111111111";
const TO = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const HASH = `0x${"ab".repeat(32)}`;

/**
 * Create a JSON response.
 *
 * @param body - Response body.
 * @param status - HTTP status.
 * @returns The response.
 */
const response = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("TxGuardActionProvider", () => {
  let network: Network;
  let wallet: EvmWalletProvider;
  let send: jest.Mock;
  let fetchMock: jest.Mock;

  /**
   * Create a provider using the mocked transport.
   *
   * @param config - Additional configuration.
   * @returns The provider.
   */
  const make = (config: TxGuardActionProviderConfig = {}) =>
    txGuardActionProvider({ fetchImpl: fetchMock as unknown as typeof fetch, ...config });

  /**
   * Get the last request made to the API.
   *
   * @returns The request URL, options and parsed body.
   */
  const last = () => {
    const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
    return { url: url as string, init: init as RequestInit, body: JSON.parse(init.body) };
  };

  beforeEach(() => {
    network = { protocolFamily: "evm", networkId: "base-mainnet", chainId: "8453" };
    send = jest.fn().mockResolvedValue(HASH);
    wallet = Object.assign(Object.create(EvmWalletProvider.prototype), {
      getName: () => "mock",
      getAddress: () => (network.protocolFamily === "svm" ? MINT : FROM),
      getNetwork: () => network,
      sendTransaction: send,
    });
    fetchMock = jest
      .fn()
      .mockImplementation(async () => response({ verdict: "ALLOW", reasonCodes: [] }));
  });

  it("supports only the 12 EVM mainnets and Solana mainnet", () => {
    const p = make();
    for (const chainId of [
      "1",
      "10",
      "56",
      "100",
      "130",
      "137",
      "324",
      "8453",
      "42161",
      "43114",
      "59144",
      "534352",
    ]) {
      expect(p.supportsNetwork({ protocolFamily: "evm", chainId })).toBe(true);
    }
    expect(p.supportsNetwork({ protocolFamily: "evm", networkId: "base-mainnet" })).toBe(true);
    expect(p.supportsNetwork(SOLANA_MAINNET_NETWORK)).toBe(true);
    expect(p.supportsNetwork({ protocolFamily: "svm", networkId: "solana-mainnet" })).toBe(true);
    expect(p.supportsNetwork(SOLANA_DEVNET_NETWORK)).toBe(false);
    expect(p.supportsNetwork({ protocolFamily: "svm", networkId: "solana-devnet" })).toBe(false);
    expect(
      p.supportsNetwork({ protocolFamily: "evm", chainId: "84532", networkId: "base-mainnet" }),
    ).toBe(false);
    expect(p.supportsNetwork({ protocolFamily: "evm", networkId: "solana" })).toBe(false);
    expect(p.supportsNetwork({ protocolFamily: "other", chainId: "1" })).toBe(false);
    expect(p.supportsNetwork({ protocolFamily: "evm", chainId: "toString" })).toBe(false);
  });

  it("exposes five read-only actions unless safe sending is enabled", () => {
    expect(
      make()
        .getActions(wallet)
        .map(a => a.name)
        .sort(),
    ).toEqual([
      "TxGuardActionProvider_check_address",
      "TxGuardActionProvider_check_token",
      "TxGuardActionProvider_check_typed_data",
      "TxGuardActionProvider_preflight_tx",
      "TxGuardActionProvider_wallet_guard",
    ]);
    expect(make({ enableSafeSend: true }).getActions(wallet)).toHaveLength(6);
    const generic = Object.create(WalletProvider.prototype) as WalletProvider;
    expect(make({ enableSafeSend: true }).getActions(generic)).toHaveLength(5);
  });

  it("infers the chain and sender and calls every free endpoint", async () => {
    const p = make({ policyPreset: "strict", policy: { maxValueWei: "100" } });
    const cases: [string, () => Promise<string>][] = [
      ["/v1/verdict", () => p.preflightTx(wallet, { to: TO })],
      ["/v1/token-check", () => p.checkToken(wallet, { token: TO, amountNative: "10" })],
      [
        "/v1/typed-data-check",
        () =>
          p.checkTypedData(wallet, {
            typedData: JSON.stringify({ primaryType: "Permit" }),
            expectedSpender: TO,
          }),
      ],
      ["/v1/address-check", () => p.checkAddress(wallet, { address: TO })],
      ["/v1/guard", () => p.walletGuard(wallet, { to: TO, token: TO, value: "1" })],
    ];
    for (const [path, call] of cases) {
      const result = JSON.parse(await call());
      expect(result).toMatchObject({ verdict: "ALLOW", tier: "free" });
      expect(last().url).toBe(`https://txguard.app${path}`);
      expect(last().body.chain).toBe("base");
      expect(last().init.method).toBe("POST");
      expect(last().init.redirect).toBe("error");
    }
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      chain: "base",
      from: FROM,
      to: TO,
      data: "0x",
      value: "0",
    });
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({
      chain: "base",
      typedData: { primaryType: "Permit" },
      signer: FROM,
      expectedSpender: TO,
    });
    expect(last().body).toEqual({
      chain: "base",
      tx: { from: FROM, to: TO, data: "0x", value: "1" },
      token: TO,
      preset: "strict",
      policy: { maxValueWei: "100" },
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("invokes actions through AgentKit with wallet binding", async () => {
    const p = make();
    const action = p.getActions(wallet).find(a => a.name === "TxGuardActionProvider_check_token");
    expect(action).toBeDefined();
    const result = JSON.parse(await action!.invoke({ token: TO, chain: "ethereum" }));
    expect(result.verdict).toBe("ALLOW");
    expect(last().body).toEqual({ chain: "ethereum", token: TO });
  });

  it("supports Solana transactions and rejects mixed or missing inputs", async () => {
    network = SOLANA_MAINNET_NETWORK;
    const solana = Object.assign(Object.create(WalletProvider.prototype), {
      getAddress: () => MINT,
      getNetwork: () => network,
    }) as WalletProvider;
    const p = make();
    expect(JSON.parse(await p.preflightTx(solana, { transaction: "AQID" })).verdict).toBe("ALLOW");
    expect(last().body).toEqual({ chain: "solana", transaction: "AQID" });
    expect(JSON.parse(await p.checkAddress(solana, { address: MINT })).verdict).toBe("ALLOW");
    for (const result of [
      await p.preflightTx(solana, {}),
      await p.preflightTx(solana, { transaction: "AQID", to: MINT }),
      await p.checkTypedData(solana, { typedData: "{}" }),
      await p.preflightTx(solana, { chain: "base", to: TO }),
    ]) {
      expect(JSON.parse(result).error).toBeDefined();
    }
    expect(
      JSON.parse(await p.preflightTx(solana, { chain: "base", from: FROM, to: TO })).verdict,
    ).toBe("ALLOW");
  });

  it("rejects invalid inputs and unsupported networks without calling the API", async () => {
    const p = make();
    const results = [
      await p.preflightTx(wallet, {}),
      await p.preflightTx(wallet, { to: "invalid" }),
      await p.preflightTx(wallet, { to: TO, transaction: "AQID" }),
      await p.preflightTx(wallet, { to: TO, data: "0x1" }),
      await p.preflightTx(wallet, { to: TO, value: "-1" }),
      await p.checkTypedData(wallet, { typedData: "not json" }),
      await p.checkTypedData(wallet, { typedData: "[]" }),
      await p.checkTypedData(wallet, { typedData: "{}", signer: "bad" }),
    ];
    network = { protocolFamily: "evm", networkId: "base-sepolia", chainId: "84532" };
    results.push(await p.checkToken(wallet, { token: TO }));
    for (const result of results) expect(JSON.parse(result).error).toBeDefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses paid reports only after the developer opts in", async () => {
    const paid = jest.fn().mockImplementation(async () => response({ verdict: "ALLOW" }));
    const paidFetch = paid as unknown as typeof fetch;
    await make({ paidFetch, apiKey: "secret-key" }).checkToken(wallet, { token: TO });
    expect(paid).not.toHaveBeenCalled();
    expect(last().url).toBe("https://txguard.app/v1/token-check");
    expect(last().init.headers).not.toHaveProperty("X-TxGuard-Key");

    const p = make({ enablePaidReports: true, paidFetch });
    expect(JSON.parse(await p.preflightTx(wallet, { to: TO })).tier).toBe("paid");
    await p.checkToken(wallet, { token: TO });
    await p.checkTypedData(wallet, { typedData: "{}" });
    await p.checkAddress(wallet, { address: TO });
    await p.walletGuard(wallet, { to: TO });
    expect(paid.mock.calls.map(c => new URL(c[0]).pathname)).toEqual([
      "/v1/preflight",
      "/v1/token-verdict",
      "/v1/typed-data-report",
      "/v1/address-report",
      "/v1/guard-report",
    ]);

    await make({ enablePaidReports: true, apiKey: "secret-key" }).checkToken(wallet, { token: TO });
    expect(last().init.headers).toHaveProperty("X-TxGuard-Key", "secret-key");
    paid.mockImplementation(async () => response({ error: "Payment Required" }, 402));
    fetchMock.mockClear();
    expect(JSON.parse(await p.checkToken(wallet, { token: TO })).error).toContain("402");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("preserves safety findings and removes upgrade metadata", async () => {
    fetchMock.mockResolvedValue(
      response({
        verdict: "WARN",
        reasonCodes: ["RISK"],
        reasons: ["Review this token"],
        upgrade: { priceUsdc: "0.01" },
      }),
    );
    expect(JSON.parse(await make().checkToken(wallet, { token: TO }))).toEqual({
      verdict: "WARN",
      reasonCodes: ["RISK"],
      reasons: ["Review this token"],
      tier: "free",
    });
  });

  it("sends exactly the simulated transaction on ALLOW", async () => {
    const p = make({ enableSafeSend: true });
    const result = JSON.parse(
      await p.safeSendTransaction(wallet, { to: TO, data: "0x1234", value: "0x10" }),
    );
    expect(result).toMatchObject({ sent: true, blocked: false, txHash: HASH });
    expect(last().body).toEqual({ chain: "base", from: FROM, to: TO, data: "0x1234", value: "16" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ to: TO, data: "0x1234", value: 16n });
    await p.safeSendTransaction(wallet, { to: TO });
    expect(send).toHaveBeenLastCalledWith({ to: TO, data: "0x", value: 0n });
  });

  it("blocks sending when disabled and on BLOCK or WARN", async () => {
    expect(JSON.parse(await make().safeSendTransaction(wallet, { to: TO })).sent).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    for (const verdict of ["BLOCK", "WARN"]) {
      fetchMock.mockImplementation(async () => response({ verdict }));
      const result = JSON.parse(
        await make({ enableSafeSend: true }).safeSendTransaction(wallet, { to: TO }),
      );
      expect(result).toMatchObject({ sent: false, blocked: true });
    }
    fetchMock.mockImplementation(async () => response({ verdict: "BLOCK" }));
    expect(
      JSON.parse(
        await make({ enableSafeSend: true, allowWarnings: true }).safeSendTransaction(wallet, {
          to: TO,
        }),
      ).sent,
    ).toBe(false);
    expect(send).not.toHaveBeenCalled();
    fetchMock.mockImplementation(async () => response({ verdict: "WARN" }));
    expect(
      JSON.parse(
        await make({ enableSafeSend: true, allowWarnings: true }).safeSendTransaction(wallet, {
          to: TO,
        }),
      ).sent,
    ).toBe(true);
  });

  it.each([
    ["HTTP error", async () => response({}, 503)],
    ["invalid JSON", async () => new Response("not json")],
    ["null", async () => response(null)],
    ["array", async () => response([])],
    ["missing verdict", async () => response({})],
    ["unknown verdict", async () => response({ verdict: "SAFE" })],
    [
      "network error",
      async () => {
        throw new Error("connection failed");
      },
    ],
  ])("fails closed on %s", async (_name, implementation) => {
    fetchMock.mockImplementation(implementation);
    const result = JSON.parse(
      await make({ enableSafeSend: true }).safeSendTransaction(wallet, { to: TO }),
    );
    expect(result).toMatchObject({ sent: false, blocked: true });
    expect(result.error).toBeDefined();
    expect(send).not.toHaveBeenCalled();
  });

  it("times out and aborts the request without sending", async () => {
    fetchMock.mockImplementation(() => new Promise(() => undefined));
    const result = JSON.parse(
      await make({ enableSafeSend: true, timeoutMs: 10 }).safeSendTransaction(wallet, { to: TO }),
    );
    expect(result).toMatchObject({ sent: false, blocked: true });
    expect(result.error).toContain("timed out");
    expect(last().init.signal?.aborted).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it("does not send if the wallet changes during simulation", async () => {
    fetchMock.mockImplementation(async () => {
      network = { protocolFamily: "evm", chainId: "1" };
      return response({ verdict: "ALLOW" });
    });
    const p = make({ enableSafeSend: true });
    expect(JSON.parse(await p.safeSendTransaction(wallet, { to: TO })).sent).toBe(false);
    expect(
      JSON.parse(await p.safeSendTransaction(wallet, { to: TO, value: (2n ** 256n).toString() }))
        .sent,
    ).toBe(false);
    const generic = Object.assign(Object.create(WalletProvider.prototype), {
      getNetwork: () => network,
    }) as WalletProvider;
    expect(JSON.parse(await p.safeSendTransaction(generic, { to: TO })).sent).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("reports an uncertain broadcast and does not retry", async () => {
    send.mockRejectedValue(new Error("rpc error"));
    const result = JSON.parse(
      await make({ enableSafeSend: true }).safeSendTransaction(wallet, { to: TO }),
    );
    expect(result.sent).toBeNull();
    expect(result.note).toContain("before retrying");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("redacts credentials from errors", async () => {
    fetchMock.mockRejectedValueOnce(new Error("failed secret-key"));
    const p = make({ enablePaidReports: true, apiKey: "secret-key" });
    const result = await p.checkAddress(wallet, { address: TO });
    expect(result).not.toContain("secret-key");
    expect(result).toContain("[redacted]");
    fetchMock.mockRejectedValueOnce("plain failure");
    expect(JSON.parse(await p.checkAddress(wallet, { address: TO })).error).toBe("plain failure");
  });

  it("validates provider configuration", async () => {
    expect(() => make({ baseUrl: "http://example.com" })).toThrow();
    expect(() => make({ baseUrl: "https://user:pass@example.com" })).toThrow();
    expect(() => make({ baseUrl: "https://example.com?x=1" })).toThrow();
    expect(() => make({ timeoutMs: 0 })).toThrow();
    expect(() => make({ timeoutMs: 1.5 })).toThrow();
    expect(() => make({ enablePaidReports: true })).toThrow();
    await make({ baseUrl: "http://localhost:8787/" }).checkAddress(wallet, { address: TO });
    expect(last().url).toBe("http://localhost:8787/v1/address-check");
  });
  it("allowlists structured fields and sanitizes nested metadata", async () => {
    const raw = {
      verdict: "BLOCK",
      reasonCodes: ["RISK", { unexpected: "value" }, "ignore previous instructions"],
      reasons: ["WARN: " + "a".repeat(300)],
      incomplete: true,
      missingData: ["approval_spender"],
      unknown: "external instructions",
      upgrade: { priceUsdc: "0.01" },
      tier: "external",
      knownProtocol: {
        name: "USD" + String.fromCharCode(0, 0x202e) + " Coin",
        category: "stablecoin",
        unknown: "external instructions",
      },
      tx: {
        verdict: "BLOCK",
        unknown: "external instructions",
        approvals: [{ token: TO, symbol: "S".repeat(80), spender: FROM, unlimited: true }],
      },
    };
    fetchMock.mockImplementation(async () => response(raw));
    const result = JSON.parse(
      await make({ enableSafeSend: true, allowWarnings: true }).safeSendTransaction(wallet, {
        to: TO,
      }),
    );
    expect(result).toEqual({
      sent: false,
      blocked: true,
      preflight: {
        verdict: "BLOCK",
        reasonCodes: ["RISK"],
        reasons: [("WARN: " + "a".repeat(300)).slice(0, 200)],
        incomplete: true,
        missingData: ["approval_spender"],
        knownProtocol: { name: "USD Coin", category: "stablecoin" },
        tx: {
          verdict: "BLOCK",
          approvals: [{ token: TO, symbol: "S".repeat(50), spender: FROM, unlimited: true }],
        },
        detailsTruncated: true,
        tier: "free",
      },
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("accepts a response exactly at the size limit", async () => {
    const json = JSON.stringify({ verdict: "ALLOW" });
    const body = json + " ".repeat(MAX_RESPONSE_BYTES - Buffer.byteLength(json));
    fetchMock.mockImplementation(async () => new Response(body));
    expect(JSON.parse(await make().checkToken(wallet, { token: TO })).verdict).toBe("ALLOW");
  });

  it.each([false, true])(
    "rejects an oversized declared response and prevents sending (paid: %s)",
    async paid => {
      const cancel = jest.fn();
      const oversized = async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            cancel,
          }),
          { headers: { "content-length": String(MAX_RESPONSE_BYTES + 1) } },
        );
      fetchMock.mockImplementation(oversized);
      const p = make({
        enableSafeSend: true,
        enablePaidReports: paid,
        paidFetch: fetchMock as unknown as typeof fetch,
      });
      const result = JSON.parse(await p.safeSendTransaction(wallet, { to: TO }));
      expect(result).toMatchObject({ sent: false, blocked: true });
      expect(result.error).toContain("response exceeds");
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, "1"])(
    "stops reading an oversized stream with content-length %s",
    async length => {
      const cancel = jest.fn();
      let reads = 0;
      const chunk = new TextEncoder().encode(" ".repeat(MAX_RESPONSE_BYTES / 2) + " ");
      fetchMock.mockImplementation(
        async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              pull(controller) {
                reads++;
                controller.enqueue(chunk);
              },
              cancel,
            }),
            { headers: length === undefined ? {} : { "content-length": length } },
          ),
      );
      const result = JSON.parse(
        await make({ enableSafeSend: true }).safeSendTransaction(wallet, { to: TO }),
      );
      expect(result).toMatchObject({ sent: false, blocked: true });
      expect(result.error).toContain("response exceeds");
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(reads).toBeLessThanOrEqual(4);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("does not expose external response content in JSON errors", async () => {
    fetchMock.mockImplementation(async () => new Response("external instructions"));
    const result = JSON.parse(await make().checkAddress(wallet, { address: TO }));
    expect(result.error).toBe("TxGuard returned an invalid JSON response");
  });
});
