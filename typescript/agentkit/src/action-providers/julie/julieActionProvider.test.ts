import { JulieActionProvider, julieActionProvider } from "./julieActionProvider";
import type { JulieFetchFn } from "./client";

const CONTRACT = "0x0000000000000000000000000000000000000001";

function mockFetch(status: number, body: unknown): jest.MockedFunction<JulieFetchFn> {
  return jest.fn(async () => ({
    status,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  }));
}

describe("JulieActionProvider", () => {
  it("is network-agnostic", () => {
    const provider = julieActionProvider();
    expect(provider).toBeInstanceOf(JulieActionProvider);
    expect(provider.supportsNetwork()).toBe(true);
  });

  it("audit_contract calls /api/audit with contract and chain and returns the report", async () => {
    const fetchFn = mockFetch(200, { verdict: "ok", honeypot: false });
    const provider = julieActionProvider({ fetchFn });

    const result = JSON.parse(
      await provider.auditContract({ contract: CONTRACT, chain: "base" }),
    );

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const url = fetchFn.mock.calls[0][0];
    expect(url).toContain("https://juliesecuritynetwork.com/api/audit?");
    expect(url).toContain(`contract=${CONTRACT}`);
    expect(url).toContain("chain=base");
    expect(result).toEqual({ verdict: "ok", honeypot: false });
  });

  it("audit_contract defaults the chain to base", async () => {
    const fetchFn = mockFetch(200, { verdict: "ok" });
    const provider = julieActionProvider({ fetchFn });

    await provider.auditContract({ contract: CONTRACT, chain: "base" });

    expect(fetchFn.mock.calls[0][0]).toContain("chain=base");
  });

  it("fails closed on HTTP 402: returns x402 payment terms and no verdict", async () => {
    const fetchFn = mockFetch(402, { accepts: [{ scheme: "exact", network: "base" }] });
    const provider = julieActionProvider({ fetchFn });

    const result = JSON.parse(
      await provider.auditContract({ contract: CONTRACT, chain: "base" }),
    );

    expect(result.payment_required).toBe(true);
    expect(result.protocol).toBe("x402");
    expect(result.price_usd).toBe("0.01");
    expect(result.verdict).toBeUndefined();
    expect(result.honeypot).toBeUndefined();
  });

  it("check_honeypot extracts verdict fields from the audit response", async () => {
    const fetchFn = mockFetch(200, {
      honeypot: true,
      verdict: "quarantined",
      unrelated: "field",
    });
    const provider = julieActionProvider({ fetchFn });

    const result = JSON.parse(
      await provider.checkHoneypot({ contract: CONTRACT, chain: "ethereum" }),
    );

    expect(result.honeypot).toBe(true);
    expect(result.verdict).toBe("quarantined");
    expect(result.contract).toBe(CONTRACT);
    expect(result.unrelated).toBeUndefined();
  });

  it("check_honeypot passes a 402 through untouched", async () => {
    const fetchFn = mockFetch(402, { error: "payment required" });
    const provider = julieActionProvider({ fetchFn });

    const result = JSON.parse(
      await provider.checkHoneypot({ contract: CONTRACT, chain: "base" }),
    );

    expect(result.payment_required).toBe(true);
    expect(result.honeypot).toBeUndefined();
  });

  it("quarantine_status calls the free count endpoint", async () => {
    const fetchFn = mockFetch(200, { count: 123456 });
    const provider = julieActionProvider({ fetchFn });

    const result = JSON.parse(await provider.quarantineStatus({}));

    expect(fetchFn.mock.calls[0][0]).toBe(
      "https://juliesecuritynetwork.com/api/quarantine/count",
    );
    expect(result).toEqual({ count: 123456 });
  });

  it("returns a structured error (no verdict) on a non-2xx response", async () => {
    const fetchFn = mockFetch(500, { error: "boom" });
    const provider = julieActionProvider({ fetchFn });

    const result = JSON.parse(
      await provider.auditContract({ contract: CONTRACT, chain: "base" }),
    );

    expect(result.error).toBe("julie_api_error");
    expect(result.status).toBe(500);
    expect(result.verdict).toBeUndefined();
  });

  it("returns a structured error when the API is unreachable", async () => {
    const fetchFn: JulieFetchFn = async () => {
      throw new Error("network down");
    };
    const provider = julieActionProvider({ fetchFn });

    const result = JSON.parse(
      await provider.auditContract({ contract: CONTRACT, chain: "base" }),
    );

    expect(result.error).toBe("julie_request_failed");
  });

  it("rejects an empty contract without calling the API", async () => {
    const fetchFn = mockFetch(200, {});
    const provider = julieActionProvider({ fetchFn });

    const result = JSON.parse(
      await provider.auditContract({ contract: "  ", chain: "base" }),
    );

    expect(result.error).toBe("missing_contract");
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
