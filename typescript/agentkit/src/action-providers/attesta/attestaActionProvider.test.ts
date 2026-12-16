import { attestaActionProvider } from "./attestaActionProvider";
import { EvmWalletProvider } from "../../wallet-providers";

const ok = (body: unknown) => ({ ok: true, status: 200, json: jest.fn().mockResolvedValue(body) });
const err = (status: number, code: string, message: string) => ({
  ok: false,
  status,
  json: jest.fn().mockResolvedValue({ error: { code, message } }),
});

describe("AttestaActionProvider", () => {
  const fetchMock = jest.fn();
  global.fetch = fetchMock;

  const wallet = {
    getAddress: jest.fn().mockReturnValue("0x1111111111111111111111111111111111111111"),
    signMessage: jest.fn().mockResolvedValue("0xsigned"),
  } as unknown as jest.Mocked<EvmWalletProvider>;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("supports every network", () => {
    expect(attestaActionProvider().supportsNetwork()).toBe(true);
  });

  describe("getVerdict", () => {
    it("returns the verdict for a job id", async () => {
      const verdict = { job_key: "0xabc", status: "finalized", result: { verdict: "Match" } };
      fetchMock.mockResolvedValue(ok(verdict));
      const result = await attestaActionProvider().getVerdict({ id: "job_1" });
      expect(JSON.parse(result)).toEqual(verdict);
      expect(fetchMock.mock.calls[0][0]).toBe("https://api.attestagpu.xyz/v1/verdicts/job_1");
      expect(fetchMock.mock.calls[0][1].method).toBe("GET");
    });

    it("reports API errors", async () => {
      fetchMock.mockResolvedValue(err(404, "not_found", "verifier record not found"));
      const result = await attestaActionProvider().getVerdict({ id: "job_missing" });
      expect(result).toContain("Error getting Attesta verdict: not_found");
    });
  });

  describe("listVerdicts", () => {
    it("passes the filters and a default limit", async () => {
      fetchMock.mockResolvedValue(ok({ count: 0, verdicts: [] }));
      await attestaActionProvider({ apiUrl: "https://example.test/" }).listVerdicts({
        gpu: "H100",
        provider: null,
        limit: null,
      });
      expect(fetchMock.mock.calls[0][0]).toBe("https://example.test/v1/verdicts?limit=20&gpu=H100");
    });

    it("handles network errors", async () => {
      fetchMock.mockRejectedValue(new Error("Network error"));
      const result = await attestaActionProvider().listVerdicts({
        gpu: null,
        provider: null,
        limit: 5,
      });
      expect(result).toContain("Error listing Attesta verdicts: Network error");
    });
  });

  describe("quote", () => {
    it("posts the quote with an idempotency key and the default trust class", async () => {
      fetchMock.mockResolvedValue(ok({ quote_id: "qt_1" }));
      const result = await attestaActionProvider().quote({
        sku: "H100",
        gpus: 2,
        hours: 6,
        trustClass: null,
      });
      expect(JSON.parse(result).quote_id).toBe("qt_1");
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("https://api.attestagpu.xyz/v1/quotes");
      expect(JSON.parse(init.body)).toEqual({
        sku: "H100",
        gpus: 2,
        hours: 6,
        trust_class: "aggregated",
      });
      expect(init.headers["idempotency-key"].length).toBeGreaterThanOrEqual(8);
      expect(init.headers.authorization).toBeUndefined();
    });
  });

  describe("rent", () => {
    it("signs in with the wallet, previews, then launches without sending any transaction", async () => {
      fetchMock
        .mockResolvedValueOnce(ok({ nonce: "n1", message: "Attesta sign-in\nWallet: 0x1111" }))
        .mockResolvedValueOnce(ok({ api_key: "atk_test", wallet: "0x1111", kind: "buyer" }))
        .mockResolvedValueOnce(ok({ preview_id: "pv_1", max_exposure_usdg: "10" }))
        .mockResolvedValueOnce(ok({ id: "job_1", state: "awaiting_payment", next_actions: [] }));
      const provider = attestaActionProvider();

      const preview = JSON.parse(
        await provider.rent(wallet, { quoteId: "qt_1", previewId: null, confirm: false }),
      );
      expect(preview.preview_id).toBe("pv_1");
      expect(wallet.signMessage).toHaveBeenCalledWith("Attesta sign-in\nWallet: 0x1111");
      expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
        nonce: "n1",
        signature: "0xsigned",
        label: "agentkit",
      });
      expect(fetchMock.mock.calls[2][1].headers.authorization).toBe("Bearer atk_test");

      const job = JSON.parse(
        await provider.rent(wallet, { quoteId: "qt_1", previewId: "pv_1", confirm: true }),
      );
      expect(job.id).toBe("job_1");
      expect(fetchMock.mock.calls[3][0]).toBe("https://api.attestagpu.xyz/v1/jobs");
      expect(JSON.parse(fetchMock.mock.calls[3][1].body)).toEqual({
        preview_id: "pv_1",
        quote_id: "qt_1",
      });
      expect(wallet.signMessage).toHaveBeenCalledTimes(1);
    });

    it("uses a configured API key instead of signing in", async () => {
      fetchMock.mockResolvedValueOnce(ok({ preview_id: "pv_2" }));
      await attestaActionProvider({ apiKey: "atk_given" }).rent(wallet, {
        quoteId: "qt_2",
        previewId: null,
        confirm: false,
      });
      expect(wallet.signMessage).not.toHaveBeenCalled();
      expect(fetchMock.mock.calls[0][1].headers.authorization).toBe("Bearer atk_given");
    });

    it("reports a failed sign-in", async () => {
      fetchMock
        .mockResolvedValueOnce(ok({ nonce: "n1", message: "m" }))
        .mockResolvedValueOnce(err(403, "bad_signature", "signature does not match wallet"));
      const result = await attestaActionProvider().rent(wallet, {
        quoteId: "qt_1",
        previewId: null,
        confirm: false,
      });
      expect(result).toContain("Error renting on Attesta: bad_signature");
    });
  });
});
