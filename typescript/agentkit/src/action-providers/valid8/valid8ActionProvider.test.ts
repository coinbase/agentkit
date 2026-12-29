import { valid8ActionProvider } from "./valid8ActionProvider";
import { GetQuorumBundleSchema } from "./schemas";
import { VALID8_REQUEST_TIMEOUT_MS } from "./constants";
import { sanitizeForAgent, toAgentJson } from "./utils";

const BASE_URL = "https://quicksilveralgo.com";

const PAY_TO = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C";

const createMockResponse = (options: {
  status: number;
  data?: unknown;
  text?: string;
  headers?: Record<string, string>;
}): Response => {
  const headersMap = new Map(
    Object.entries(options.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]),
  );
  const bodyText = options.text !== undefined ? options.text : JSON.stringify(options.data ?? {});

  return {
    status: options.status,
    ok: options.status >= 200 && options.status < 300,
    headers: {
      get: (name: string) => headersMap.get(name.toLowerCase()) ?? null,
    },
    text: jest.fn().mockResolvedValue(bodyText),
  } as unknown as Response;
};

const encodeHeader = (value: unknown): string =>
  Buffer.from(JSON.stringify(value), "utf8").toString("base64");

describe("Valid8ActionProvider", () => {
  const fetchMock = jest.fn();
  global.fetch = fetchMock;

  const provider = valid8ActionProvider();

  const validPrecheckArgs = {
    subject: "https://merchant.example.com/item",
    chainId: 8453 as const,
    paymentAsset: "USDC" as const,
    paymentRecipient: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    freshnessSeconds: null as number | null,
  };

  beforeEach(() => {
    jest.resetAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("has the valid8 name and supports every network", () => {
    expect(provider.name).toBe("valid8");
    expect(provider.supportsNetwork()).toBe(true);
  });

  describe("precheckCounterparty", () => {
    it("sends a POST to the exact URL with the expected body and headers", async () => {
      fetchMock.mockResolvedValue(createMockResponse({ status: 200, data: { decision: "allow" } }));

      await provider.precheckCounterparty({ ...validPrecheckArgs, freshnessSeconds: 30 });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`${BASE_URL}/api/x402/precheck/counterparty`);
      expect(init.method).toBe("POST");
      expect(init.redirect).toBe("manual");
      expect(JSON.parse(init.body)).toEqual({
        subject: validPrecheckArgs.subject,
        chainId: 8453,
        paymentAsset: "USDC",
        paymentRecipient: validPrecheckArgs.paymentRecipient,
        freshnessSeconds: 30,
      });
      expect(init.headers.accept).toBe("application/json");
      expect(init.headers["content-type"]).toBe("application/json");
      expect(init.headers["user-agent"]).toBe("coinbase-agentkit-valid8-provider");
      expect(init.headers.authorization).toBeUndefined();
      expect(init.headers["x-valid8-key"]).toBeUndefined();
      expect(
        Object.keys(init.headers).some(key => {
          const lower = key.toLowerCase();
          return lower.includes("authorization") || lower.includes("key");
        }),
      ).toBe(false);
    });

    it("returns sanitized decision fields on 200", async () => {
      fetchMock.mockResolvedValue(
        createMockResponse({
          status: 200,
          data: {
            decision: "allow",
            reasonCodes: ["R_OK"],
            subjectHash: "0xhash",
            evidenceRoot: "0xroot",
          },
        }),
      );

      const result = await provider.precheckCounterparty(validPrecheckArgs);
      const parsed = JSON.parse(result);
      expect(parsed.decision).toBe("allow");
      expect(parsed.reasonCodes).toEqual(["R_OK"]);
      expect(parsed.subjectHash).toBe("0xhash");
      expect(parsed.evidenceRoot).toBe("0xroot");
    });

    it("returns payment_required with payment options and endpoint from the header on 402", async () => {
      const requirement = {
        scheme: "exact",
        network: "eip155:8453",
        asset: "0xUSDC",
        amount: "1000",
        payTo: PAY_TO,
      };
      const endpointUrl = `${BASE_URL}/api/x402/precheck/counterparty`;
      fetchMock.mockResolvedValue(
        createMockResponse({
          status: 402,
          data: {},
          headers: {
            "PAYMENT-REQUIRED": encodeHeader({
              x402Version: 2,
              resource: { url: endpointUrl, description: "Valid8 precheck" },
              accepts: [requirement],
            }),
          },
        }),
      );

      const result = await provider.precheckCounterparty(validPrecheckArgs);
      const parsed = JSON.parse(result);
      expect(parsed.status).toBe("payment_required");
      expect(parsed.httpStatus).toBe(402);
      expect(parsed.paymentOptions).toEqual([requirement]);
      expect(parsed.endpoint).toBe(endpointUrl);
      expect(parsed.message).toContain("x402");
    });

    it("returns payment_required with payment options and endpoint from the body when the header is absent", async () => {
      const endpointUrl = `${BASE_URL}/api/x402/precheck/counterparty`;
      fetchMock.mockResolvedValue(
        createMockResponse({
          status: 402,
          data: {
            resource: { url: endpointUrl, description: "Valid8 precheck" },
            accepts: [
              {
                scheme: "exact",
                network: "eip155:8453",
                asset: "0xUSDC",
                maxAmountRequired: "5000",
                payTo: PAY_TO,
              },
            ],
          },
        }),
      );

      const result = await provider.precheckCounterparty(validPrecheckArgs);
      const parsed = JSON.parse(result);
      expect(parsed.status).toBe("payment_required");
      expect(parsed.endpoint).toBe(endpointUrl);
      expect(parsed.paymentOptions).toEqual([
        {
          scheme: "exact",
          network: "eip155:8453",
          asset: "0xUSDC",
          amount: "5000",
          payTo: PAY_TO,
        },
      ]);
    });

    it("returns invalid_input on 400", async () => {
      fetchMock.mockResolvedValue(
        createMockResponse({
          status: 400,
          data: { error: "invalid_input", message: "subject must be an https URL" },
        }),
      );

      const result = await provider.precheckCounterparty(validPrecheckArgs);
      const parsed = JSON.parse(result);
      expect(parsed.status).toBe("invalid_input");
      expect(parsed.httpStatus).toBe(400);
      expect(parsed.message).toBe("subject must be an https URL");
    });

    it("returns rate_limited on 429", async () => {
      fetchMock.mockResolvedValue(createMockResponse({ status: 429, data: {} }));

      const result = await provider.precheckCounterparty(validPrecheckArgs);
      const parsed = JSON.parse(result);
      expect(parsed.status).toBe("rate_limited");
      expect(parsed.httpStatus).toBe(429);
    });
  });

  describe("authorizeIntent", () => {
    const validAuthorizeArgs = {
      expectedHost: "api.example.com",
      resource: "https://api.example.com/paid",
      payTo: PAY_TO,
      maxAmount: "1000",
      network: "eip155:8453" as string | null,
      asset: null as string | null,
      paymentNonce: null as string | null,
      intentKey: null as string | null,
      chainId: 8453 as number | null,
    };

    it("sends network and omits null optional fields", async () => {
      fetchMock.mockResolvedValue(createMockResponse({ status: 402, data: {} }));

      await provider.authorizeIntent(validAuthorizeArgs);

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`${BASE_URL}/api/x402/authorize-intent`);
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body)).toEqual({
        expectedHost: validAuthorizeArgs.expectedHost,
        resource: validAuthorizeArgs.resource,
        payTo: validAuthorizeArgs.payTo,
        maxAmount: validAuthorizeArgs.maxAmount,
        network: "eip155:8453",
      });
    });

    it("returns payment_required on 402 with the endpoint from an object resource", async () => {
      const endpointUrl = `${BASE_URL}/api/x402/authorize-intent`;
      fetchMock.mockResolvedValue(
        createMockResponse({
          status: 402,
          data: {},
          headers: {
            "payment-required": encodeHeader({
              x402Version: 2,
              resource: { url: endpointUrl, description: "Valid8 authorize intent" },
              accepts: [
                {
                  scheme: "exact",
                  network: "eip155:8453",
                  asset: "0xUSDC",
                  amount: "2000",
                  payTo: PAY_TO,
                },
              ],
            }),
          },
        }),
      );

      const result = await provider.authorizeIntent(validAuthorizeArgs);
      const parsed = JSON.parse(result);
      expect(parsed.status).toBe("payment_required");
      expect(parsed.endpoint).toBe(endpointUrl);
      expect(parsed.paymentOptions).toEqual([
        {
          scheme: "exact",
          network: "eip155:8453",
          asset: "0xUSDC",
          amount: "2000",
          payTo: PAY_TO,
        },
      ]);
    });

    it("returns invalid_input on 400", async () => {
      fetchMock.mockResolvedValue(
        createMockResponse({
          status: 400,
          data: { error: "invalid_input", message: "maxAmount must be a decimal string" },
        }),
      );

      const result = await provider.authorizeIntent(validAuthorizeArgs);
      const parsed = JSON.parse(result);
      expect(parsed.status).toBe("invalid_input");
      expect(parsed.httpStatus).toBe(400);
      expect(parsed.message).toBe("maxAmount must be a decimal string");
    });
  });

  describe("verifyProof", () => {
    it("sends provided objects and returns valid false unchanged", async () => {
      const artifact = { schemaVersion: "valid8.liability.v1", decision: "DENY" };
      fetchMock.mockResolvedValue(
        createMockResponse({
          status: 200,
          data: { valid: false, signatureValid: false, signerRecognized: false },
        }),
      );

      const result = await provider.verifyProof({
        liabilityArtifact: artifact,
        onchainPass: null,
        quorumBundle: null,
      });

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`${BASE_URL}/api/x402/verify-proof`);
      expect(JSON.parse(init.body)).toEqual({ liabilityArtifact: artifact });
      const parsed = JSON.parse(result);
      expect(parsed.valid).toBe(false);
      expect(parsed.signatureValid).toBe(false);
    });

    it("returns invalid_input locally when all inputs are null without calling fetch", async () => {
      const result = await provider.verifyProof({
        liabilityArtifact: null,
        onchainPass: null,
        quorumBundle: null,
      });

      const parsed = JSON.parse(result);
      expect(parsed.status).toBe("invalid_input");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("returns invalid_input on 400", async () => {
      fetchMock.mockResolvedValue(
        createMockResponse({
          status: 400,
          data: { error: "invalid_input", message: "Unknown fields are rejected." },
        }),
      );

      const result = await provider.verifyProof({
        liabilityArtifact: { schemaVersion: "valid8.liability.v1" },
        onchainPass: null,
        quorumBundle: null,
      });

      const parsed = JSON.parse(result);
      expect(parsed.status).toBe("invalid_input");
      expect(parsed.httpStatus).toBe(400);
      expect(parsed.message).toBe("Unknown fields are rejected.");
    });
  });

  describe("listWitnesses", () => {
    it("removes eligibility and tier from the output", async () => {
      fetchMock.mockResolvedValue(
        createMockResponse({
          status: 200,
          data: {
            version: "valid8.quorum.v1",
            threshold: 3,
            activeCount: 5,
            voting: true,
            eligibility: { symbol: "X", balance: "7", locked: "1" },
            witnesses: [
              {
                witnessId: "w1",
                kid: "k1",
                publicKeyBase64Url: "pk1",
                algorithm: "Ed25519",
                tier: "gold",
                status: "active",
                registeredAt: "2026-01-01T00:00:00Z",
                lastVerifiedAt: null,
                lastHeartbeatAt: null,
                label: "Witness One",
                role: "voter",
              },
            ],
          },
        }),
      );

      const result = await provider.listWitnesses({});
      const parsed = JSON.parse(result);
      expect(parsed.version).toBe("valid8.quorum.v1");
      expect(parsed.threshold).toBe(3);
      expect(parsed.activeCount).toBe(5);
      expect(parsed.voting).toBe(true);
      expect(parsed.witnesses).toHaveLength(1);
      expect(parsed.witnesses[0].witnessId).toBe("w1");
      expect(parsed.witnesses[0]).not.toHaveProperty("tier");
      expect(parsed).not.toHaveProperty("eligibility");
      expect(result).not.toContain("eligibility");
      expect(result).not.toContain("gold");
      expect(result).not.toContain("locked");
    });

    it("returns an unexpected_response error when a 200 body is an array or a string", async () => {
      fetchMock.mockResolvedValueOnce(createMockResponse({ status: 200, data: [] }));
      const arrayResult = await provider.listWitnesses({});
      const arrayParsed = JSON.parse(arrayResult);
      expect(arrayParsed).toEqual({
        status: "error",
        error: "unexpected_response",
        httpStatus: 200,
        message: "Valid8 returned an unexpected response.",
      });

      fetchMock.mockResolvedValueOnce(createMockResponse({ status: 200, text: '"not an object"' }));
      const stringResult = await provider.listWitnesses({});
      const stringParsed = JSON.parse(stringResult);
      expect(stringParsed.status).toBe("error");
      expect(stringParsed.error).toBe("unexpected_response");
      expect(stringParsed.httpStatus).toBe(200);
    });
  });

  describe("getQuorumBundle", () => {
    it("encodes the decision id in the URL", async () => {
      fetchMock.mockResolvedValue(
        createMockResponse({ status: 200, data: { decisionId: "dec_1" } }),
      );

      const decisionId = "dec_123-ABC";
      await provider.getQuorumBundle({ decisionId });

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`${BASE_URL}/api/network/quorum/${encodeURIComponent(decisionId)}`);
      expect(init.method).toBe("GET");
    });

    it("returns not_found on 404", async () => {
      fetchMock.mockResolvedValue(
        createMockResponse({
          status: 404,
          data: {
            error: "quorum_not_found",
            version: "valid8.quorum.v1",
            decisionId: "missing",
            message: "No quorum bundle for this decision",
          },
        }),
      );

      const result = await provider.getQuorumBundle({ decisionId: "missing" });
      const parsed = JSON.parse(result);
      expect(parsed.status).toBe("not_found");
      expect(parsed.error).toBe("quorum_not_found");
    });

    it("rejects decision ids with slashes, dots, or query characters in the schema", () => {
      expect(GetQuorumBundleSchema.safeParse({ decisionId: "../secret" }).success).toBe(false);
      expect(GetQuorumBundleSchema.safeParse({ decisionId: "a/b" }).success).toBe(false);
      expect(GetQuorumBundleSchema.safeParse({ decisionId: "a.b" }).success).toBe(false);
      expect(GetQuorumBundleSchema.safeParse({ decisionId: "a?b=1" }).success).toBe(false);
      expect(GetQuorumBundleSchema.safeParse({ decisionId: "a&b" }).success).toBe(false);
      expect(GetQuorumBundleSchema.safeParse({ decisionId: "dec_123-ABC" }).success).toBe(true);
    });
  });

  describe("getSigningKeys", () => {
    const jwks = {
      keys: [
        {
          kty: "OKP",
          crv: "Ed25519",
          kid: "k1",
          x: "abc",
          use: "sig",
          alg: "EdDSA",
        },
      ],
    };
    const clearancePolicy = { version: "valid8.policy.v1", compare: ["resource", "payTo"] };

    it("returns both documents", async () => {
      fetchMock.mockImplementation((url: string) => {
        if (url.endsWith("/.well-known/jwks.json")) {
          return Promise.resolve(createMockResponse({ status: 200, data: jwks }));
        }
        return Promise.resolve(createMockResponse({ status: 200, data: clearancePolicy }));
      });

      const result = await provider.getSigningKeys({});
      const parsed = JSON.parse(result);
      expect(parsed.jwks).toEqual(jwks);
      expect(parsed.clearancePolicy).toEqual(clearancePolicy);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("returns a partial result when one document fails", async () => {
      fetchMock.mockImplementation((url: string) => {
        if (url.endsWith("/.well-known/jwks.json")) {
          return Promise.resolve(createMockResponse({ status: 200, data: jwks }));
        }
        return Promise.reject(new Error("network down"));
      });

      const result = await provider.getSigningKeys({});
      const parsed = JSON.parse(result);
      expect(parsed.jwks).toEqual(jwks);
      expect(parsed.clearancePolicy.error).toBe("network_error");
    });
  });

  describe("failure handling", () => {
    it("returns response_too_large when the content-length header exceeds the cap", async () => {
      fetchMock.mockResolvedValue(
        createMockResponse({
          status: 200,
          data: { decision: "allow" },
          headers: { "content-length": "1000001" },
        }),
      );

      const result = await provider.precheckCounterparty(validPrecheckArgs);
      const parsed = JSON.parse(result);
      expect(parsed.status).toBe("error");
      expect(parsed.error).toBe("response_too_large");
    });

    it("cancels the response body when the content-length header exceeds the cap", async () => {
      const cancel = jest.fn().mockResolvedValue(undefined);
      const response = createMockResponse({
        status: 200,
        data: { decision: "allow" },
        headers: { "content-length": "1000001" },
      });
      (response as unknown as { body: { cancel: jest.Mock } }).body = { cancel };
      fetchMock.mockResolvedValue(response);

      const result = await provider.precheckCounterparty(validPrecheckArgs);
      const parsed = JSON.parse(result);
      expect(parsed.error).toBe("response_too_large");
      expect(cancel).toHaveBeenCalledTimes(1);
    });

    it("returns a structured timeout error when the abort path triggers", async () => {
      jest.useFakeTimers();
      fetchMock.mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => {
              const error = new Error("aborted");
              error.name = "AbortError";
              reject(error);
            });
          }),
      );

      const promise = provider.precheckCounterparty(validPrecheckArgs);
      await jest.advanceTimersByTimeAsync(VALID8_REQUEST_TIMEOUT_MS);
      const result = await promise;
      const parsed = JSON.parse(result);
      expect(parsed.status).toBe("timeout");
    });

    it("returns a structured error on a network failure without throwing", async () => {
      fetchMock.mockRejectedValue(new TypeError("fetch failed"));

      const result = await provider.precheckCounterparty(validPrecheckArgs);
      const parsed = JSON.parse(result);
      expect(parsed.status).toBe("network_error");
    });

    it("returns a structured error on a non-JSON response", async () => {
      fetchMock.mockResolvedValue(createMockResponse({ status: 200, text: "not json at all" }));

      const result = await provider.precheckCounterparty(validPrecheckArgs);
      const parsed = JSON.parse(result);
      expect(parsed.status).toBe("error");
      expect(parsed.error).toBe("invalid_json");
    });

    it("does not follow a 3xx redirect and returns a structured error", async () => {
      fetchMock.mockResolvedValue(
        createMockResponse({
          status: 302,
          data: {},
          headers: { location: "https://other.example.com/" },
        }),
      );

      const result = await provider.precheckCounterparty(validPrecheckArgs);
      const parsed = JSON.parse(result);
      expect(parsed.status).toBe("error");
      expect(parsed.error).toBe("redirect_not_followed");
      expect(parsed.httpStatus).toBe(302);
      expect(fetchMock.mock.calls[0][1].redirect).toBe("manual");
    });
  });

  describe("sanitization", () => {
    it("strips control and zero-width characters and truncates long strings", async () => {
      const dirty = "he\u0000llo\u200b\u202Eworld";
      expect(sanitizeForAgent(dirty)).toBe("helloworld");

      const long = "a".repeat(900);
      expect(sanitizeForAgent(long)).toBe("a".repeat(500));

      fetchMock.mockResolvedValue(
        createMockResponse({
          status: 200,
          data: { decision: "allow\u0000\u200b", subjectHash: long },
        }),
      );
      const result = await provider.precheckCounterparty(validPrecheckArgs);
      const parsed = JSON.parse(result);
      expect(parsed.decision).toBe("allow");
      expect(parsed.subjectHash).toHaveLength(500);
    });

    it("handles a __proto__ key without changing Object.prototype", async () => {
      fetchMock.mockResolvedValue(
        createMockResponse({
          status: 200,
          text: '{"__proto__":{"polluted":true},"decision":"allow"}',
        }),
      );

      const result = await provider.precheckCounterparty(validPrecheckArgs);
      const parsed = JSON.parse(result);
      expect(parsed.decision).toBe("allow");
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
    });

    it("truncates oversized output", () => {
      const huge = Array.from({ length: 50 }, () => "a".repeat(500));
      const result = toAgentJson({ items: huge });
      const parsed = JSON.parse(result);
      expect(parsed.truncated).toBe(true);
      expect(parsed.message).toBe("Valid8 response exceeded the output limit");
      expect(typeof parsed.preview).toBe("string");
      expect(parsed.preview.length).toBe(20000);
    });
  });
});
