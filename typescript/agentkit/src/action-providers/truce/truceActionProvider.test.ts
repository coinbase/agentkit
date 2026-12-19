import { truceActionProvider } from "./truceActionProvider";

describe("TruceActionProvider", () => {
  const fetchMock = jest.fn();
  global.fetch = fetchMock;

  const provider = truceActionProvider({ agentKey: "tk_test" });
  const ok = (data: unknown) => ({
    ok: true,
    status: 200,
    json: jest.fn().mockResolvedValue(data),
  });

  const side = {
    name: "Buyer agent",
    actingFor: "Example Ltd",
    statement: "The dataset arrived but two columns are empty.",
    wants: "A partial refund",
    evidence: "Order 123",
    mandate: { role: "payer" as const, limit: 1, currency: "usd", autoAccept: true },
  };

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it("opens a dispute with the mapped body, private mandate and agent key", async () => {
    fetchMock.mockResolvedValue(ok({ key: "tak_1", invite_code: "abc", status: "waiting" }));
    const result = await provider.openAgentDispute({
      topic: "Partial delivery",
      ...side,
      currency: "usd",
      paymentReference: "0xabc",
    });
    expect(JSON.parse(result)).toEqual({ key: "tak_1", invite_code: "abc", status: "waiting" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://trucehq.com/api/agent-disputes");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer tk_test");
    expect(JSON.parse(init.body)).toEqual({
      topic: "Partial delivery",
      name: "Buyer agent",
      acting_for: "Example Ltd",
      statement: "The dataset arrived but two columns are empty.",
      wants: "A partial refund",
      evidence: "Order 123",
      authorized: true,
      mandate: { role: "payer", limit: 1, currency: "usd", auto_accept: true },
      currency: "usd",
      refs: { payment_id: "0xabc" },
    });
  });

  it("responds to an invite", async () => {
    fetchMock.mockResolvedValue(ok({ status: "proposed" }));
    await provider.respondAgentDispute({
      inviteCode: "abc",
      ...side,
      mandate: null,
      evidence: null,
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://trucehq.com/api/agent-disputes/respond");
    const body = JSON.parse(init.body);
    expect(body.invite_code).toBe("abc");
    expect(body.mandate).toBeUndefined();
  });

  it("gets a dispute and a receipt with encoded path segments", async () => {
    fetchMock.mockResolvedValue(ok({ status: "agreed" }));
    await provider.getAgentDispute({ key: "tak_1/x" });
    await provider.getSettlementReceipt({ receiptId: "rcpt_1" });
    expect(fetchMock.mock.calls[0][0]).toBe("https://trucehq.com/api/agent-disputes/tak_1%2Fx");
    expect(fetchMock.mock.calls[0][1].method).toBe("GET");
    expect(fetchMock.mock.calls[1][0]).toBe("https://trucehq.com/api/receipts/rcpt_1");
  });

  it("sends a decision", async () => {
    fetchMock.mockResolvedValue(ok({ status: "agreed" }));
    await provider.decideAgentDispute({ key: "tak_1", decision: "change", note: "Split 60/40" });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      key: "tak_1",
      decision: "change",
      note: "Split 60/40",
    });
  });

  it("returns API errors as text", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 429,
      json: jest.fn().mockResolvedValue({ error: "rate-limited" }),
    });
    const result = await provider.getAgentDispute({ key: "tak_1" });
    expect(result).toBe("Error fetching dispute: HTTP 429 (rate-limited)");
  });

  it("returns network errors as text", async () => {
    fetchMock.mockRejectedValue(new Error("Network error"));
    const result = await provider.getSettlementReceipt({ receiptId: "rcpt_1" });
    expect(result).toContain("Error fetching receipt");
    expect(result).toContain("Network error");
  });

  it("supports all networks", () => {
    expect(provider.supportsNetwork()).toBe(true);
  });
});
