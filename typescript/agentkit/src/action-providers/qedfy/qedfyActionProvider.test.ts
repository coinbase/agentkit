import { createHash, createPrivateKey, createPublicKey, sign } from "crypto";
import { recoverTypedDataAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { EvmWalletProvider } from "../../wallet-providers";
import { Network } from "../../network";
import {
  qedfyActionProvider,
  usdcToAtoms,
  atomsToUsdc,
  buildCheckRequest,
} from "./qedfyActionProvider";
import { QedfyMaxSafePayoutSchema, QedfyPreflightCheckSchema } from "./schemas";
import { verifyQedfyReceipt, verifyQedfyStats, canonicalJson } from "./receipt";
import liveReceipt from "./fixtures/receipt_allow_base_mainnet.json";

// Deterministic test issuer key (NOT the production key), added to the trusted set only inside this test file.
const TEST_SEED = Buffer.alloc(32, 7);
const pkcs8 = (seed: Buffer) =>
  Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);
jest.mock("./constants", () => {
  const actual = jest.requireActual("./constants");
  const c = jest.requireActual("crypto");
  const der = Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"),
    Buffer.alloc(32, 7),
  ]);
  const pub = c
    .createPublicKey(c.createPrivateKey({ key: der, format: "der", type: "pkcs8" }))
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  return { ...actual, QEDFY_ISSUER_KEYS: [...actual.QEDFY_ISSUER_KEYS, pub] };
});

const PROD_KEY = "ad284d1b606fcef165989ade94f4ad4c62bcb0f303b9d1dec7b42fe2ec10a660";
const testPriv = createPrivateKey({ key: pkcs8(TEST_SEED), format: "der", type: "pkcs8" });
const TEST_PUB = createPublicKey(testPriv)
  .export({ format: "der", type: "spki" })
  .subarray(-32)
  .toString("hex");
const rogueKey = createPrivateKey({
  key: pkcs8(Buffer.alloc(32, 9)),
  format: "der",
  type: "pkcs8",
});

const SAFE = "0x06FF39B10aC09d48F391aAdec277B6E093676826";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const OFFER = {
  scheme: "exact",
  network: "eip155:8453",
  amount: "250000",
  payTo: SAFE,
  asset: USDC,
  maxTimeoutSeconds: 300,
  extra: { name: "USD Coin", version: "2" },
};
const sha = (s: string) => createHash("sha256").update(s).digest();

const makeReceipt = (
  request: string,
  verdict: "ALLOW" | "BLOCK",
  payer: string,
  signer = testPriv,
) => {
  const f = Buffer.alloc(332);
  f.write("M4-CALL-v1", 0, "ascii");
  f.writeBigUInt64BE(8453n, 16);
  sha(request).copy(f, 56);
  sha(JSON.stringify({ verdict })).copy(f, 88);
  Buffer.from(payer.slice(2), "hex").copy(f, 120);
  Buffer.alloc(32, 0xab).copy(f, 140);
  f.writeBigUInt64BE(75488693n, 172);
  f.writeBigUInt64BE(250000n, 212);
  f.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)), 220);
  f[228] = 1;
  f[229] = verdict === "ALLOW" ? 1 : 2;
  sign(null, f.subarray(0, 268), signer).copy(f, 268);
  return f.toString("hex");
};

const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
const mockWallet = {
  toSigner: () => account,
  signTypedData: (td: Parameters<typeof account.signTypedData>[0]) => account.signTypedData(td),
  getAddress: () => account.address,
  getNetwork: () => ({ protocolFamily: "evm", networkId: "base-mainnet", chainId: "8453" }),
  readContract: jest.fn(),
} as unknown as EvmWalletProvider;

type Mode = "ok" | "badPayTo" | "badNetwork" | "expensive" | "rogueSigner" | "busy";
type Step = 202 | 503 | "net";

/**
 * Builds a fetch mock that behaves like the QEDFY gateway and enclave.
 *
 * @param mode - Behaviour of the mocked server
 * @param script - Answers to return to the first paid requests (202, 503 or a network error) before the receipt
 * @returns The fetch mock and counters
 */
function gateway(mode: Mode, script: Step[] = []) {
  const seen = { paid: 0, sigs: new Set<string>(), urls: new Set<string>() };
  const steps = [...script];
  const fetchMock = jest.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    seen.urls.add(String(_url));
    const req = new Request(_url as string, init);
    const body = await req.text();
    const sig = req.headers.get("payment-signature");
    if (!sig) {
      const offer =
        mode === "badPayTo"
          ? { ...OFFER, payTo: "0x" + "99".repeat(20) }
          : mode === "badNetwork"
            ? { ...OFFER, network: "eip155:1" }
            : mode === "expensive"
              ? { ...OFFER, amount: "5000000" }
              : OFFER;
      const pr = {
        x402Version: 2,
        resource: { url: "https://api.qedfy.com/v1/call" },
        accepts: [offer],
      };
      return new Response(JSON.stringify(pr), {
        status: 402,
        headers: { "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(pr)).toString("base64") },
      });
    }
    seen.paid++;
    seen.sigs.add(sig);
    const p = JSON.parse(Buffer.from(sig, "base64").toString());
    // strict enclave format: exactly these top-level keys, lowercase payTo/asset, a payment identifier
    expect(Object.keys(p).sort()).toEqual(["accepted", "extensions", "payload", "x402Version"]);
    expect(p.accepted).toMatchObject({
      scheme: "exact",
      network: "eip155:8453",
      amount: "250000",
      payTo: SAFE.toLowerCase(),
      asset: USDC.toLowerCase(),
    });
    expect(p.extensions["payment-identifier"].info.id).toBeTruthy();
    const step = steps.shift();
    if (step === "net") throw new TypeError("fetch failed");
    if (step === 202)
      return new Response(JSON.stringify({ status: "PAYMENT_PENDING_L2" }), { status: 202 });
    if (step === 503 || mode === "busy")
      return new Response(
        JSON.stringify({ error: "ENCLAVE_UPSTREAM_UNAVAILABLE", charged: false }),
        { status: 503 },
      );
    const au = p.payload.authorization;
    const recovered = await recoverTypedDataAddress({
      domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC },
      types: {
        TransferWithAuthorization: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType: "TransferWithAuthorization",
      message: {
        from: au.from,
        to: au.to,
        value: BigInt(au.value),
        validAfter: BigInt(au.validAfter),
        validBefore: BigInt(au.validBefore),
        nonce: au.nonce,
      },
      signature: p.payload.signature,
    });
    expect(recovered.toLowerCase()).toBe(account.address.toLowerCase());
    expect(au.to.toLowerCase()).toBe(SAFE.toLowerCase());
    expect(au.value).toBe("250000");
    const g = JSON.parse(body).graph;
    const verdict = g.reserve - g.scenarios[0][0] >= g.floor ? "ALLOW" : "BLOCK";
    const hex = makeReceipt(
      body,
      verdict,
      account.address.toLowerCase(),
      mode === "rogueSigner" ? rogueKey : testPriv,
    );
    return new Response(JSON.stringify({ result: { verdict }, m4call01: hex }), { status: 200 });
  });
  return { fetchMock, seen };
}

describe("QEDFY amounts and request", () => {
  it("converts USDC strings to atoms without floats", () => {
    expect(usdcToAtoms("90000")).toBe(90000000000n);
    expect(usdcToAtoms("0.25")).toBe(250000n);
    expect(() => usdcToAtoms("-1")).toThrow();
    expect(() => usdcToAtoms("0.0000001")).toThrow();
    expect(atomsToUsdc(80000000000n)).toBe("80000");
    expect(atomsToUsdc(250000n)).toBe("0.25");
  });

  it("builds the canonical check request", () => {
    expect(buildCheckRequest(100000000000n, 20000000000n, 90000000000n)).toBe(
      '{"graph":{"floor":20000000000,"reserve":100000000000,"scenarios":[[90000000000]],"unit":"USDC_micro"},"kind":"time_reserve_netting"}',
    );
  });

  it("validates schemas", () => {
    expect(
      QedfyMaxSafePayoutSchema.safeParse({ reserveUsdc: "1000", floorUsdc: "200" }).success,
    ).toBe(true);
    expect(
      QedfyPreflightCheckSchema.safeParse({ reserveUsdc: "1", floorUsdc: "x", payoutUsdc: "1" })
        .success,
    ).toBe(false);
  });
});

describe("QEDFY receipt verification", () => {
  it("verifies a live Base mainnet receipt against the pinned production key", async () => {
    const r = await verifyQedfyReceipt(
      liveReceipt.receipt_hex,
      { request: liveReceipt.request, payer: liveReceipt.payer, amountAtoms: 250000 },
      [PROD_KEY],
    );
    expect(r.valid).toBe(true);
    expect(r.verdict).toBe("ALLOW");
    expect(r.receiptSha256).toBe(liveReceipt.receipt_sha256);
    expect(r.fields?.tx).toBe(liveReceipt.tx);
  });

  it("rejects a tampered receipt, a foreign payer and a different request", async () => {
    const hex = liveReceipt.receipt_hex;
    const tampered = hex.slice(0, 600) + (hex[600] === "0" ? "1" : "0") + hex.slice(601);
    expect((await verifyQedfyReceipt(tampered, {}, [PROD_KEY])).valid).toBe(false);
    expect(
      (await verifyQedfyReceipt(hex, { payer: "0x" + "12".repeat(20) }, [PROD_KEY])).valid,
    ).toBe(false);
    expect(
      (await verifyQedfyReceipt(hex, { request: liveReceipt.request + " " }, [PROD_KEY])).valid,
    ).toBe(false);
  });

  it("verifies signed stats and rejects tampered stats", async () => {
    const stats = { halted: false, p1_enabled: true, price_atoms: 250000 };
    const h = sha(canonicalJson({ domain: "QEDFY-P1-STATS-v1", node_pubkey: TEST_PUB, stats }));
    const doc = {
      node_pubkey: TEST_PUB,
      stats,
      signed_sha256: h.toString("hex"),
      signature: sign(null, h, testPriv).toString("hex"),
    };
    expect(await verifyQedfyStats(doc, [TEST_PUB])).toBe(true);
    expect(await verifyQedfyStats({ ...doc, stats: { ...stats, halted: true } }, [TEST_PUB])).toBe(
      false,
    );
    expect(await verifyQedfyStats(doc, [PROD_KEY])).toBe(false);
  });
});

describe("QedfyActionProvider", () => {
  const provider = qedfyActionProvider({ paymentWaitSeconds: 1, retryDelayMs: 10 });
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it("supports only Base mainnet", () => {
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

  it("rejects a price cap above 0.25 USDC", () => {
    expect(() => qedfyActionProvider({ maxPriceAtoms: 250001n })).toThrow();
  });

  it("computes the max safe payout locally", async () => {
    const out = JSON.parse(await provider.maxSafePayout({ reserveUsdc: "1000", floorUsdc: "200" }));
    expect(out).toEqual({ maxSafePayoutUsdc: "800", signed: false });
  });

  it("returns BLOCK for a payout that breaks the floor, with a verified receipt", async () => {
    const { fetchMock, seen } = gateway("ok");
    global.fetch = fetchMock as unknown as typeof fetch;
    const out = JSON.parse(
      await provider.preflightCheck(mockWallet, {
        reserveUsdc: "100000",
        floorUsdc: "20000",
        payoutUsdc: "90000",
      }),
    );
    expect(out.verdict).toBe("BLOCK");
    expect(out.receiptVerified).toBe(true);
    expect(out.safeToExecute).toBe(false);
    expect(seen.paid).toBe(1);
  });

  it("returns ALLOW and safeToExecute for a payout that keeps the floor", async () => {
    const { fetchMock } = gateway("ok");
    global.fetch = fetchMock as unknown as typeof fetch;
    const out = JSON.parse(
      await provider.preflightCheck(mockWallet, {
        reserveUsdc: "100000",
        floorUsdc: "20000",
        payoutUsdc: "50000",
      }),
    );
    expect(out.verdict).toBe("ALLOW");
    expect(out.safeToExecute).toBe(true);
    expect(out.receiptHex).toHaveLength(664);
  });

  it.each(["badPayTo", "badNetwork", "expensive"] as Mode[])(
    "refuses a hostile offer (%s) before signing anything",
    async mode => {
      const { fetchMock, seen } = gateway(mode);
      global.fetch = fetchMock as unknown as typeof fetch;
      const out = JSON.parse(
        await provider.preflightCheck(mockWallet, {
          reserveUsdc: "1",
          floorUsdc: "0",
          payoutUsdc: "1",
        }),
      );
      expect(out.safeToExecute).toBe(false);
      expect(out.paid).toBe(false);
      expect(out.error).toContain("nothing paid");
      expect(seen.paid).toBe(0);
    },
  );

  it("never returns ALLOW for a receipt signed by an unknown key", async () => {
    const { fetchMock } = gateway("rogueSigner");
    global.fetch = fetchMock as unknown as typeof fetch;
    const out = JSON.parse(
      await provider.preflightCheck(mockWallet, {
        reserveUsdc: "100000",
        floorUsdc: "0",
        payoutUsdc: "1",
      }),
    );
    expect(out.safeToExecute).toBe(false);
    expect(out.receiptVerified).toBe(false);
  });

  it("warns not to pay again when the node fails after payment", async () => {
    const { fetchMock } = gateway("busy");
    global.fetch = fetchMock as unknown as typeof fetch;
    const out = JSON.parse(
      await provider.preflightCheck(mockWallet, {
        reserveUsdc: "100000",
        floorUsdc: "0",
        payoutUsdc: "1",
      }),
    );
    expect(out.safeToExecute).toBe(false);
    expect(out.paymentState).toBe("unknown");
    expect(out.error).toContain("Do not sign a new payment");
  });

  it("pays the enclave directly by default, not the gateway", async () => {
    const { fetchMock, seen } = gateway("ok");
    global.fetch = fetchMock as unknown as typeof fetch;
    await provider.preflightCheck(mockWallet, {
      reserveUsdc: "100000",
      floorUsdc: "0",
      payoutUsdc: "1",
    });
    expect([...seen.urls]).toEqual(["https://p8090.m357.opf-mainnet-rofl-35.rofl.app/v1/call"]);
  });

  it.each([[[503]], [[202]], [["net"]], [[503, 202]]] as Step[][][])(
    "re-sends the SAME signed payment after %j and never signs a second one",
    async script => {
      const { fetchMock, seen } = gateway("ok", script);
      global.fetch = fetchMock as unknown as typeof fetch;
      const out = JSON.parse(
        await provider.preflightCheck(mockWallet, {
          reserveUsdc: "100000",
          floorUsdc: "20000",
          payoutUsdc: "50000",
        }),
      );
      expect(out.verdict).toBe("ALLOW");
      expect(out.safeToExecute).toBe(true);
      expect(seen.sigs.size).toBe(1);
    },
  );

  it("signs exactly once even when the node stays unavailable until the wait ends", async () => {
    const { fetchMock, seen } = gateway("busy");
    global.fetch = fetchMock as unknown as typeof fetch;
    const out = JSON.parse(
      await provider.preflightCheck(mockWallet, {
        reserveUsdc: "100000",
        floorUsdc: "0",
        payoutUsdc: "1",
      }),
    );
    expect(out.safeToExecute).toBe(false);
    expect(out.error).toContain("signed once and not re-signed");
    expect(seen.paid).toBeGreaterThan(1);
    expect(seen.sigs.size).toBe(1);
  });
});
