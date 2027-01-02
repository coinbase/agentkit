import { NodetrailClient } from "./client";
import { nodetrailActionProvider } from "./nodetrailActionProvider";

describe("NodetrailActionProvider", () => {
  const fetchMock = jest.fn();
  global.fetch = fetchMock;

  beforeEach(() => {
    jest.resetAllMocks();
  });

  const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) => ({
    status,
    headers: {
      get: (name: string) => headers[name.toLowerCase()] ?? null,
    },
    text: async () => JSON.stringify(body),
  });

  it("supports all networks", () => {
    const provider = nodetrailActionProvider();
    expect(provider.supportsNetwork({} as never)).toBe(true);
  });

  describe("info", () => {
    it("returns the info payload without payment", async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true, prices: {} }));

      const provider = nodetrailActionProvider();
      const result = await provider.info({});
      const parsed = JSON.parse(result);

      expect(parsed.ok).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0][0])).toContain("/api/x402/v1/info");
    });
  });

  describe("tokenScan", () => {
    it("pays the 402 quote through the signer and retries with PAYMENT-SIGNATURE", async () => {
      const quote = { x402Version: 2, accepts: [{ scheme: "exact", amount: "10000" }] };
      const encoded = Buffer.from(JSON.stringify(quote)).toString("base64");
      fetchMock
        .mockResolvedValueOnce(jsonResponse({}, 402, { "payment-required": encoded }))
        .mockResolvedValueOnce(jsonResponse({ ok: true, paid: true }));

      const signPayment = jest.fn(async () => "signed-payment");
      const provider = nodetrailActionProvider(new NodetrailClient({ signer: { signPayment } }));
      const result = await provider.tokenScan({
        address: "So11111111111111111111111111111111111111112",
        chain: "solana",
      });
      const parsed = JSON.parse(result);

      expect(parsed).toEqual({ ok: true, paid: true });
      expect(signPayment).toHaveBeenCalledTimes(1);
      expect(signPayment).toHaveBeenCalledWith(quote);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1][1]).toEqual({
        headers: { "PAYMENT-SIGNATURE": "signed-payment" },
      });
    });

    it("returns an error payload when payment is required but no signer is configured", async () => {
      const quote = { x402Version: 2, accepts: [] };
      const encoded = Buffer.from(JSON.stringify(quote)).toString("base64");
      fetchMock.mockResolvedValueOnce(jsonResponse({}, 402, { "payment-required": encoded }));

      const provider = nodetrailActionProvider();
      const result = await provider.tokenScan({
        address: "So11111111111111111111111111111111111111112",
        chain: "solana",
      });
      const parsed = JSON.parse(result);

      expect(parsed.success).toBe(false);
      expect(parsed.error).toContain("Payment required");
    });
  });
});
