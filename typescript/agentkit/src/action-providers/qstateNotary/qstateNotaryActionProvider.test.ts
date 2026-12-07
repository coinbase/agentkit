import { createHash } from "crypto";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import {
  QstateNotaryActionProvider,
  qstateNotaryActionProvider,
} from "./qstateNotaryActionProvider";
import { NotarizeBatchSchema, NotarizeHashSchema, VerifyReceiptSchema } from "./schemas";
import { EvmWalletProvider } from "../../wallet-providers";
import { Network } from "../../network";

jest.mock("@x402/fetch");
jest.mock("@x402/evm/exact/client");

const mockFetchWithPayment = jest.fn();
const mockFetch = jest.fn();
const mockX402Client = {
  setSpendControls: jest.fn(),
  registerPolicy: jest.fn(),
};

jest
  .mocked(x402Client)
  .mockImplementation(() => mockX402Client as unknown as InstanceType<typeof x402Client>);
jest.mocked(wrapFetchWithPayment).mockReturnValue(mockFetchWithPayment);

global.fetch = mockFetch;

const HASH = "8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4";
const RECEIPT = {
  receipt_format: "qstate-notary/v1",
  type: "single",
  hash: HASH,
  signature: "AAAA",
};

/**
 * Builds a fetch Response with a JSON body.
 *
 * @param status - HTTP status
 * @param body - JSON body
 * @param headers - Extra headers
 * @returns The response
 */
function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("QstateNotaryActionProvider", () => {
  let provider: QstateNotaryActionProvider;
  let walletProvider: jest.Mocked<EvmWalletProvider>;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(wrapFetchWithPayment).mockReturnValue(mockFetchWithPayment);
    provider = qstateNotaryActionProvider();
    walletProvider = {
      toSigner: jest
        .fn()
        .mockReturnValue({ address: "0x1234567890123456789012345678901234567890" }),
      readContract: jest.fn(),
      getNetwork: jest.fn().mockReturnValue({ protocolFamily: "evm", networkId: "base-mainnet" }),
    } as unknown as jest.Mocked<EvmWalletProvider>;
  });

  describe("constructor", () => {
    it("rejects a non-https base URL", () => {
      expect(() => new QstateNotaryActionProvider({ baseUrl: "http://example.com" })).toThrow(
        "https",
      );
    });

    it("rejects a negative payment cap", () => {
      expect(() => new QstateNotaryActionProvider({ maxPaymentUsdc: -1 })).toThrow(
        "maxPaymentUsdc",
      );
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

  describe("schemas", () => {
    it("defaults hashAlg to sha256", () => {
      const parsed = NotarizeHashSchema.parse({ hash: HASH });
      expect(parsed.hashAlg).toBe("sha256");
    });

    it("rejects a context with a newline", () => {
      expect(() => NotarizeHashSchema.parse({ hash: HASH, context: "a\nb" })).toThrow();
    });

    it("caps a batch at 1,000 hashes", () => {
      expect(() => NotarizeBatchSchema.parse({ hashes: Array(1001).fill(HASH) })).toThrow();
      expect(() => NotarizeBatchSchema.parse({ hashes: [] })).toThrow();
    });

    it("accepts a receipt with an optional batch item", () => {
      const parsed = VerifyReceiptSchema.parse({
        receipt: RECEIPT,
        item: { hash: HASH, index: 0, audit_path: [] },
      });
      expect(parsed.item?.index).toBe(0);
    });
  });

  describe("notarizeHash", () => {
    it("pays and posts the digest to /api/notarize", async () => {
      const proof = { success: true, transaction: "0xabc", network: "eip155:8453" };
      mockFetchWithPayment.mockResolvedValue(
        jsonResponse(200, RECEIPT, { "payment-response": btoa(JSON.stringify(proof)) }),
      );

      const result = JSON.parse(
        await provider.notarizeHash(walletProvider, {
          hash: "0x" + HASH.toUpperCase(),
          hashAlg: "sha256",
          context: "invoice-1",
        }),
      );

      expect(mockFetchWithPayment).toHaveBeenCalledWith(
        "https://qstate.tensorust.com/api/notarize",
        expect.objectContaining({ method: "POST" }),
      );
      const body = JSON.parse(mockFetchWithPayment.mock.calls[0][1].body);
      expect(body).toEqual({ hash: HASH, hash_alg: "sha256", context: "invoice-1" });
      expect(result.success).toBe(true);
      expect(result.data).toEqual(RECEIPT);
      expect(result.paymentProof).toEqual(proof);
    });

    it("caps payments and only pays on Base mainnet", async () => {
      mockFetchWithPayment.mockResolvedValue(jsonResponse(200, RECEIPT));
      await provider.notarizeHash(walletProvider, { hash: HASH, hashAlg: "sha256" });

      expect(mockX402Client.setSpendControls).toHaveBeenCalledWith({ maxAmountPerPayment: 0.1 });
      expect(registerExactEvmScheme).toHaveBeenCalled();
      const policy = mockX402Client.registerPolicy.mock.calls[0][0];
      const kept = policy(2, [{ network: "eip155:8453" }, { network: "eip155:84532" }]);
      expect(kept).toEqual([{ network: "eip155:8453" }]);
    });

    it("hashes text locally with sha256 and sends only the digest", async () => {
      mockFetchWithPayment.mockResolvedValue(jsonResponse(200, RECEIPT));
      await provider.notarizeHash(walletProvider, { text: "hello", hashAlg: "sha256" });

      const body = JSON.parse(mockFetchWithPayment.mock.calls[0][1].body);
      expect(body.hash).toBe(createHash("sha256").update("hello").digest("hex"));
      expect(JSON.stringify(body)).not.toContain("hello");
    });

    it("needs exactly one of hash and text", async () => {
      const both = JSON.parse(
        await provider.notarizeHash(walletProvider, { hash: HASH, text: "x", hashAlg: "sha256" }),
      );
      const neither = JSON.parse(
        await provider.notarizeHash(walletProvider, { hashAlg: "sha256" }),
      );
      expect(both.error).toBe(true);
      expect(neither.error).toBe(true);
      expect(mockFetchWithPayment).not.toHaveBeenCalled();
    });

    it("rejects a digest of the wrong length before paying", async () => {
      const result = JSON.parse(
        await provider.notarizeHash(walletProvider, { hash: HASH, hashAlg: "sha512" }),
      );
      expect(result.error).toBe(true);
      expect(result.message).toContain("128");
      expect(mockFetchWithPayment).not.toHaveBeenCalled();
    });

    it("reports a non-200 response as not settled", async () => {
      mockFetchWithPayment.mockResolvedValue(jsonResponse(400, { error: "bad hash" }));
      const result = JSON.parse(
        await provider.notarizeHash(walletProvider, { hash: HASH, hashAlg: "sha256" }),
      );
      expect(result.success).toBe(false);
      expect(result.status).toBe(400);
      expect(result.message).toContain("not settled");
    });

    it("returns an error when the payment client throws", async () => {
      mockFetchWithPayment.mockRejectedValue(new Error("insufficient USDC"));
      const result = JSON.parse(
        await provider.notarizeHash(walletProvider, { hash: HASH, hashAlg: "sha256" }),
      );
      expect(result.error).toBe(true);
      expect(result.message).toContain("insufficient USDC");
    });
  });

  describe("notarizeBatch", () => {
    it("pays and posts the digests to /api/notarize/batch", async () => {
      const batch = {
        receipt: { ...RECEIPT, type: "batch" },
        items: [{ index: 0, hash: HASH, audit_path: [] }],
      };
      mockFetchWithPayment.mockResolvedValue(jsonResponse(200, batch));

      const result = JSON.parse(
        await provider.notarizeBatch(walletProvider, { hashes: [HASH, HASH], hashAlg: "sha256" }),
      );

      expect(mockFetchWithPayment).toHaveBeenCalledWith(
        "https://qstate.tensorust.com/api/notarize/batch",
        expect.objectContaining({ method: "POST" }),
      );
      const body = JSON.parse(mockFetchWithPayment.mock.calls[0][1].body);
      expect(body).toEqual({ hashes: [HASH, HASH], hash_alg: "sha256" });
      expect(result.data).toEqual(batch);
    });

    it("rejects a malformed digest before paying", async () => {
      const result = JSON.parse(
        await provider.notarizeBatch(walletProvider, { hashes: [HASH, "abc"], hashAlg: "sha256" }),
      );
      expect(result.error).toBe(true);
      expect(mockFetchWithPayment).not.toHaveBeenCalled();
    });
  });

  describe("verifyReceipt", () => {
    it("posts the receipt to the free verify endpoint without paying", async () => {
      mockFetch.mockResolvedValue(jsonResponse(200, { valid: true }));
      const result = JSON.parse(await provider.verifyReceipt(walletProvider, { receipt: RECEIPT }));

      expect(mockFetch).toHaveBeenCalledWith(
        "https://qstate.tensorust.com/api/verify",
        expect.objectContaining({ method: "POST", body: JSON.stringify({ receipt: RECEIPT }) }),
      );
      expect(mockFetchWithPayment).not.toHaveBeenCalled();
      expect(result).toEqual({ success: true, status: 200, data: { valid: true } });
    });

    it("sends the batch item when given", async () => {
      mockFetch.mockResolvedValue(jsonResponse(200, { valid: true }));
      const item = { hash: HASH, index: 1, audit_path: [HASH] };
      await provider.verifyReceipt(walletProvider, { receipt: RECEIPT, item });

      expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ receipt: RECEIPT, item });
    });
  });
});
