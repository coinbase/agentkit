import {
  buildCheckUrl,
  errorDetails,
  formatAnswer,
  freeTierMessage,
  malformedReason,
  normalizeEvidence,
  normalizeVerdict,
  parseBody,
  parsePaymentRequired,
  summarizePaymentOptions,
  utcDay,
} from "./utils";

describe("SafeToCall utils", () => {
  describe("normalizeVerdict", () => {
    it.each(["no_flags_found", "caution", "stop"])("keeps %s", verdict => {
      expect(normalizeVerdict(verdict)).toEqual({ verdict });
    });

    it("does not map 'safe' (or other spellings) to no_flags_found", () => {
      expect(normalizeVerdict("safe")).toEqual({ verdict: null, asReturned: "safe" });
      expect(normalizeVerdict("Caution")).toEqual({ verdict: null, asReturned: "Caution" });
    });

    it("returns null for missing or unknown values", () => {
      expect(normalizeVerdict(undefined)).toEqual({ verdict: null });
      expect(normalizeVerdict(null)).toEqual({ verdict: null });
      expect(normalizeVerdict("maybe")).toEqual({ verdict: null, asReturned: "maybe" });
    });
  });

  it("formats the UTC day", () => {
    expect(utcDay(new Date("2026-12-09T23:59:59Z"))).toBe("2026-12-09");
  });

  it("builds the free-tier message", () => {
    expect(freeTierMessage("0xAbC", "2026-12-09")).toBe("SafeToCall free tier|0xAbC|2026-12-09");
  });

  it("builds check URLs", () => {
    expect(buildCheckUrl("https://safetocall.xyz//", 1, "0xabc")).toBe(
      "https://safetocall.xyz/v1/contract/1/0xabc",
    );
    expect(buildCheckUrl("https://safetocall.xyz", 8453, "0xabc", 30)).toBe(
      "https://safetocall.xyz/v1/contract/8453/0xabc?days=30",
    );
  });

  describe("parsePaymentRequired", () => {
    const required = { x402Version: 2, accepts: [{ network: "eip155:8453", amount: "20000" }] };

    it("reads the base64 header", () => {
      const header = Buffer.from(JSON.stringify(required)).toString("base64");
      expect(parsePaymentRequired(header, "")).toEqual(required);
    });

    it("falls back to the body", () => {
      expect(parsePaymentRequired("%%%", JSON.stringify(required))).toEqual(required);
      expect(parsePaymentRequired(null, JSON.stringify(required))).toEqual(required);
    });

    it("returns null when nothing is parseable", () => {
      expect(parsePaymentRequired(null, "not json")).toBeNull();
      expect(parsePaymentRequired(null, JSON.stringify({ hello: 1 }))).toBeNull();
    });

    it("summarizes options", () => {
      expect(summarizePaymentOptions(required)).toEqual({
        options: [
          { scheme: null, network: "eip155:8453", asset: null, amount: "20000", payTo: null },
        ],
        left: 0,
      });
      expect(summarizePaymentOptions(null)).toEqual({ options: [], left: 0 });
    });

    it("ignores a header that holds no object", () => {
      const header = Buffer.from('"text"').toString("base64");
      expect(parsePaymentRequired(header, JSON.stringify(required))).toEqual(required);
    });
  });

  it("parses bodies", () => {
    expect(parseBody('{"a":1}')).toEqual({ a: 1 });
    expect(parseBody("plain")).toBe("plain");
  });

  it("keeps the readable part of error bodies", () => {
    expect(errorDetails('{"error":"bad chain"}')).toEqual({ error: "bad chain" });
    expect(errorDetails('{"detail":[1],"x":2}')).toEqual({ fields_omitted: 2 });
    expect(errorDetails("plain")).toBe("plain");
    expect(errorDetails("")).toBeNull();
  });

  it("formats an answer without evidence or verdict", () => {
    const out = formatAnswer({ reason: "x", not_checked: ["y"] }, { chainId: 1, address: "0xabc" });
    expect(out.verdict).toBeNull();
    expect(out.verdict_meaning).toBe("verdict missing or not recognized; treated as no verdict");
    expect(out.evidence).toEqual([]);
    expect(out.not_checked).toEqual(["y"]);
    expect(out.request).toEqual({ chain_id: 1, address: "0xabc", days: null });
  });

  it("normalizes evidence to {label, what, url}, reading label first, then what", () => {
    const url = "https://etherscan.io/tx/0x1";
    expect(
      normalizeEvidence([
        { label: "address", what: "address", url },
        { what: "proxy implementation", url: "u2" },
        "not an object",
      ]),
    ).toEqual({
      evidence: [
        { label: "address", what: "address", url },
        { label: "proxy implementation", what: "proxy implementation", url: null },
      ],
      truncated: 1,
      linksRemoved: 1,
    });
    expect(normalizeEvidence(undefined).evidence).toEqual([]);
  });

  describe("malformedReason", () => {
    const base = { verdict: "no_flags_found", reason: "r", not_checked: ["logic bugs"] };

    it("accepts a well-formed answer", () => {
      expect(malformedReason(base)).toBeNull();
      expect(
        malformedReason({ ...base, token: { checks_passed: true, checks_not_passed: [] } }),
      ).toBeNull();
    });

    it("requires a non-empty not_checked list", () => {
      expect(malformedReason({ verdict: "caution" })).toBe("not_checked missing or empty");
      expect(malformedReason({ ...base, not_checked: [] })).toBe("not_checked missing or empty");
    });

    it("requires a reason", () => {
      expect(malformedReason({ ...base, reason: undefined })).toBe("reason missing or empty");
    });

    it("requires token.checks_passed for a token no_flags_found", () => {
      const token = { checks_passed: false, checks_not_passed: ["simulation did not run"] };
      expect(malformedReason({ ...base, token })).toContain("token.checks_passed");
      expect(malformedReason({ ...base, verdict: "caution", token })).toBeNull();
      const out = formatAnswer({ ...base, token }, { chainId: 1, address: "0xabc" });
      expect(out.verdict).toBeNull();
      expect(out.malformed).toContain("token.checks_passed");
    });
  });

  it("keeps the age of the data and the kind of caution visible", () => {
    const shown = formatAnswer(
      {
        verdict: "caution",
        reason: "r",
        not_checked: ["x"],
        caution_kind: "unexpected_\u200bchange",
        method_version: "2026.12.23.1",
        cache: {
          hit: true,
          age_seconds: 2501.3,
          chain_data_as_of: "2026-12-20T16:00:33Z",
          x: 1,
        },
      },
      { chainId: 8453, address: `0x${"11".repeat(20)}` },
    );
    expect(shown.caution_kind).toBe("unexpected_change");
    expect(shown.method_version).toBe("2026.12.23.1");
    expect(shown.cache).toEqual({
      hit: true,
      age_seconds: 2501.3,
      chain_data_as_of: "2026-12-20T16:00:33Z",
    });
    expect((shown.omitted as { fields: number }).fields).toBe(1);
  });
});
