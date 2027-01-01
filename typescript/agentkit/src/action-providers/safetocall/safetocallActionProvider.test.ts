import { readFileSync } from "fs";
import { join } from "path";
import { x402Client, x402HTTPClient, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { EvmWalletProvider } from "../../wallet-providers";
import { SafeToCallActionProvider, safeToCallActionProvider } from "./safetocallActionProvider";
import { CheckContractBeforeSendSchema } from "./schemas";
import { utcDay } from "./utils";

jest.mock("@x402/fetch");
jest.mock("@x402/evm/exact/client");
// The action decorator sends a usage analytics event through global fetch; keep tests offline.
jest.mock("../../analytics", () => ({
  sendAnalyticsEvent: jest.fn().mockResolvedValue(undefined),
}));

const mockX402Client = {
  setSpendControls: jest.fn(),
  registerPolicy: jest.fn(),
};
const mockPayingFetch = jest.fn();

jest
  .mocked(x402Client)
  .mockImplementation(() => mockX402Client as unknown as InstanceType<typeof x402Client>);
jest.mocked(x402HTTPClient).mockImplementation(
  () =>
    ({
      onPaymentRequired: jest.fn().mockReturnThis(),
    }) as unknown as InstanceType<typeof x402HTTPClient>,
);
jest.mocked(wrapFetchWithPayment).mockReturnValue(mockPayingFetch);

const mockFetch = jest.fn();
global.fetch = mockFetch;

const CONTRACT = "0xcA2E8f1F656CD25C01F05d0b243Ab1ecd4a8ffb6";
const WALLET = "0x1111111111111111111111111111111111111111";

const makeWallet = (network: { networkId?: string; chainId?: string } = {}) => {
  const wallet = Object.create(EvmWalletProvider.prototype);
  wallet.getNetwork = jest.fn().mockReturnValue({
    protocolFamily: "evm",
    networkId: network.networkId ?? "base-mainnet",
    chainId: "chainId" in network ? network.chainId : "8453",
  });
  wallet.getName = jest.fn().mockReturnValue("mock_wallet");
  wallet.getAddress = jest.fn().mockReturnValue(WALLET);
  wallet.signMessage = jest.fn().mockResolvedValue("0xsig");
  wallet.toSigner = jest.fn().mockReturnValue({ address: WALLET });
  wallet.readContract = jest.fn();
  return wallet as EvmWalletProvider;
};

const makeResponse = (options: {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}): Response =>
  new Response(
    typeof options.body === "string" ? options.body : JSON.stringify(options.body ?? {}),
    { status: options.status, headers: options.headers },
  );

const ANSWER = {
  schema: "safetocall/v0.2",
  verdict: "no_flags_found",
  reason: "no warning signal in checked items",
  checked_at_block: 123,
  evidence: [{ label: "address", url: "https://etherscan.io/address/0x" }],
  not_checked: ["logic bugs", "phishing"],
  unknowns: [],
  verdict_signals: [],
  flags: { upgraded_last_7d: false, change_pending_48h: false },
};

describe("SafeToCallActionProvider", () => {
  const originalEnv = process.env.SAFETOCALL_API_URL;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.SAFETOCALL_API_URL;
  });

  afterAll(() => {
    if (originalEnv === undefined) {
      delete process.env.SAFETOCALL_API_URL;
    } else {
      process.env.SAFETOCALL_API_URL = originalEnv;
    }
  });

  describe("checkContractBeforeSend", () => {
    it("returns the answer with the verdict, request and not_checked list", async () => {
      mockFetch.mockImplementation(async () => makeResponse({ status: 200, body: ANSWER }));
      const provider = safeToCallActionProvider();

      const result = JSON.parse(
        await provider.checkContractBeforeSend(makeWallet(), {
          address: CONTRACT,
          chainId: 1,
          days: 30,
        }),
      );

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0][0]).toBe(
        `https://safetocall.xyz/v1/contract/1/${CONTRACT}?days=30`,
      );
      expect(result.verdict).toBe("no_flags_found");
      expect(result.verdict_as_returned).toBeUndefined();
      expect(result.verdict_meaning).toContain("not an audit");
      expect(result.reason).toBe(ANSWER.reason);
      expect(result.request).toEqual({ chain_id: 1, address: CONTRACT, days: 30 });
      expect(result.not_checked).toEqual(["logic bugs", "phishing"]);
      expect(result.checked_at_block).toBe(123);
      expect(result.flags).toEqual(ANSWER.flags);
    });

    it("does not map the word 'safe' to no_flags_found (no usable verdict)", async () => {
      mockFetch.mockImplementation(async () =>
        makeResponse({ status: 200, body: { ...ANSWER, verdict: "safe" } }),
      );
      const result = JSON.parse(
        await safeToCallActionProvider().checkContractBeforeSend(makeWallet(), {
          address: CONTRACT,
          chainId: 8453,
        }),
      );

      expect(result.verdict).toBeNull();
      expect(result.verdict).not.toBe("no_flags_found");
      expect(result.verdict_as_returned).toBe("safe");
      expect(result.verdict_meaning).toContain("not recognized");
    });

    it.each([[undefined], [[]]])(
      "treats an answer with not_checked %p as malformed (no usable verdict)",
      async notChecked => {
        mockFetch.mockImplementation(async () =>
          makeResponse({ status: 200, body: { ...ANSWER, not_checked: notChecked } }),
        );
        const result = JSON.parse(
          await safeToCallActionProvider().checkContractBeforeSend(makeWallet(), {
            address: CONTRACT,
            chainId: 1,
          }),
        );

        expect(result.verdict).toBeNull();
        expect(result.malformed).toBe("not_checked missing or empty");
        expect(result.verdict_as_returned).toBe("no_flags_found");
        expect(result.not_checked).toEqual([]);
      },
    );

    it("parses the service's final signed v0.2 example answer", async () => {
      const example = JSON.parse(readFileSync(join(__dirname, "example_answer_v0_2.json"), "utf8"));
      mockFetch.mockImplementation(async () => makeResponse({ status: 200, body: example }));
      const result = JSON.parse(
        await safeToCallActionProvider().checkContractBeforeSend(makeWallet(), {
          address: example.query.address,
          chainId: 1,
        }),
      );

      expect(result.verdict).toBe("caution");
      expect(result.malformed).toBeUndefined();
      expect(result.verdict_as_returned).toBeUndefined();
      expect(result.omitted).toMatchObject({
        invalid_values: 0,
        texts_shortened: 0,
        texts_cleaned: 0,
      });
      expect(result.proxy.implementation).toBe(example.proxy.implementation);
      expect(result.control.proxy_admin.owner.kind).toBe("contract-unrecognized");
      expect(result.code_history.last_code_change.tx).toBe(
        example.code_history.last_code_change.tx,
      );
      expect(result.reason).toBe(example.reason);
      expect(result.checked_at_block).toBe(example.checked_at_block);
      const first = example.evidence[0];
      const label = first.label ?? first.what;
      expect(result.evidence[0]).toEqual({ label, what: label, url: first.url });
      expect(result.not_checked).toEqual(example.not_checked);
      expect(result.signature).toEqual(example.signature);
      expect(result.signature.scheme).toBe("EIP-191 personal_sign");
      expect(result.billing.tier).toBe("internal");
      expect(result.schema).toBe("safetocall/v0.2");
    });

    it("passes stop and caution verdicts through with their signals", async () => {
      mockFetch.mockImplementation(async () =>
        makeResponse({
          status: 200,
          body: {
            ...ANSWER,
            verdict: "stop",
            reason: "queued code change upgradeTo executes in 31 h",
            verdict_signals: ["queued code change upgradeTo executes in 31 h"],
          },
        }),
      );
      const result = JSON.parse(
        await safeToCallActionProvider().checkContractBeforeSend(makeWallet(), {
          address: CONTRACT,
          chainId: 1,
        }),
      );

      expect(result.verdict).toBe("stop");
      expect(result.verdict_signals).toEqual(["queued code change upgradeTo executes in 31 h"]);
      expect(result.verdict_meaning).toContain("48 hours");
    });

    it("bounds the evidence list", async () => {
      const evidence = Array.from({ length: 12 }, (_, i) => ({
        label: `e${i}`,
        url: `https://etherscan.io/tx/${i}`,
      }));
      mockFetch.mockImplementation(async () =>
        makeResponse({ status: 200, body: { ...ANSWER, evidence } }),
      );
      const result = JSON.parse(
        await safeToCallActionProvider().checkContractBeforeSend(makeWallet(), {
          address: CONTRACT,
          chainId: 1,
        }),
      );

      expect(result.evidence).toHaveLength(8);
      expect(result.evidence_truncated).toBe(4);
    });

    it("derives the chain id from the wallet network when chainId is omitted", async () => {
      mockFetch.mockImplementation(async () => makeResponse({ status: 200, body: ANSWER }));
      await safeToCallActionProvider().checkContractBeforeSend(
        makeWallet({ networkId: "arbitrum-mainnet", chainId: "42161" }),
        { address: CONTRACT },
      );

      expect(mockFetch.mock.calls[0][0]).toBe(
        `https://safetocall.xyz/v1/contract/42161/${CONTRACT}`,
      );
    });

    it("returns an error without calling the API when no chain id is available", async () => {
      const result = JSON.parse(
        await safeToCallActionProvider().checkContractBeforeSend(
          makeWallet({ chainId: undefined }),
          { address: CONTRACT },
        ),
      );

      expect(result.error).toBe(true);
      expect(result.message).toBe("Chain id not available");
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("uses the configured API base URL, then SAFETOCALL_API_URL", async () => {
      mockFetch.mockImplementation(async () => makeResponse({ status: 200, body: ANSWER }));
      await safeToCallActionProvider({
        apiBaseUrl: "https://127.0.0.1:8402/",
      }).checkContractBeforeSend(makeWallet(), { address: CONTRACT, chainId: 1 });
      expect(mockFetch.mock.calls[0][0]).toBe(`https://127.0.0.1:8402/v1/contract/1/${CONTRACT}`);

      process.env.SAFETOCALL_API_URL = "https://staging.example.test";
      await safeToCallActionProvider().checkContractBeforeSend(makeWallet(), {
        address: CONTRACT,
        chainId: 1,
      });
      expect(mockFetch.mock.calls[1][0]).toBe(
        `https://staging.example.test/v1/contract/1/${CONTRACT}`,
      );
    });

    it("uses a custom fetch when one is configured", async () => {
      const customFetch = jest.fn().mockResolvedValue(makeResponse({ status: 200, body: ANSWER }));
      await safeToCallActionProvider({
        fetch: customFetch as unknown as typeof fetch,
      }).checkContractBeforeSend(makeWallet(), { address: CONTRACT, chainId: 1 });

      expect(customFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("returns the 402 payment requirements as data instead of throwing", async () => {
      const required = {
        x402Version: 2,
        accepts: [
          {
            scheme: "exact",
            network: "eip155:84532",
            amount: "20000",
            asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
            payTo: "0x2222222222222222222222222222222222222222",
            maxTimeoutSeconds: 60,
          },
        ],
      };
      mockFetch.mockImplementation(async () =>
        makeResponse({
          status: 402,
          body: {},
          headers: {
            "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(required)).toString("base64"),
            "X-SafeToCall-Free-Tier": "5/day per signing address; GET /v1/free-tier",
          },
        }),
      );

      const result = JSON.parse(
        await safeToCallActionProvider().checkContractBeforeSend(makeWallet(), {
          address: CONTRACT,
          chainId: 1,
        }),
      );

      expect(result.error).toBe(true);
      expect(result.status).toBe(402);
      expect(result.details).toContain("Nothing was charged");
      expect(result.paymentOptions).toEqual([
        {
          scheme: "exact",
          network: "eip155:84532",
          asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
          amount: "20000",
          payTo: "0x2222222222222222222222222222222222222222",
        },
      ]);
      expect(result.freeTier).toBe("5/day per signing address; GET /v1/free-tier");
      expect(result.providerPaymentConfig.payWithWallet).toBe(false);
    });

    it("reads 402 requirements from the body when there is no header", async () => {
      mockFetch.mockImplementation(async () =>
        makeResponse({
          status: 402,
          body: { x402Version: 1, accepts: [{ network: "base", maxAmountRequired: "20000" }] },
        }),
      );
      const result = JSON.parse(
        await safeToCallActionProvider().checkContractBeforeSend(makeWallet(), {
          address: CONTRACT,
          chainId: 1,
        }),
      );

      expect(result.paymentOptions[0]).toMatchObject({ network: "base", amount: "20000" });
    });

    it.each([
      [400, "invalid address or unsupported chain"],
      [503, "Chain data unavailable"],
      [500, "HTTP 500"],
    ])("describes HTTP %i responses", async (status, text) => {
      mockFetch.mockImplementation(async () =>
        makeResponse({ status, body: { error: "chain 999 not supported" } }),
      );
      const result = JSON.parse(
        await safeToCallActionProvider().checkContractBeforeSend(makeWallet(), {
          address: CONTRACT,
          chainId: 999,
        }),
      );

      expect(result.error).toBe(true);
      expect(result.status).toBe(status);
      expect(result.message).toContain(text);
      expect(result.details).toEqual({ error: "chain 999 not supported" });
    });

    it("returns network errors as data instead of throwing", async () => {
      mockFetch.mockRejectedValue(new Error("connect ECONNREFUSED"));
      const result = JSON.parse(
        await safeToCallActionProvider().checkContractBeforeSend(makeWallet(), {
          address: CONTRACT,
          chainId: 1,
        }),
      );

      expect(result.error).toBe(true);
      expect(result.details).toContain("ECONNREFUSED");
    });

    it("returns a timeout as an error without a verdict", async () => {
      mockFetch.mockRejectedValue(
        Object.assign(new Error("The operation was aborted due to timeout"), {
          name: "TimeoutError",
        }),
      );
      const result = JSON.parse(
        await safeToCallActionProvider().checkContractBeforeSend(makeWallet(), {
          address: CONTRACT,
          chainId: 1,
        }),
      );

      expect(result.error).toBe(true);
      expect(result.message).toContain("timed out");
      expect(result.verdict).toBeUndefined();
    });

    it("returns invalid JSON answers as an error", async () => {
      mockFetch.mockImplementation(async () => makeResponse({ status: 200, body: "<html>" }));
      const result = JSON.parse(
        await safeToCallActionProvider().checkContractBeforeSend(makeWallet(), {
          address: CONTRACT,
          chainId: 1,
        }),
      );

      expect(result.error).toBe(true);
      expect(result.message).toBe("SafeToCall request failed");
    });
  });

  describe("free tier", () => {
    it("signs the free-tier message once per UTC day and sends the header", async () => {
      mockFetch.mockImplementation(async () =>
        makeResponse({
          status: 200,
          body: ANSWER,
          headers: { "X-SafeToCall-Free-Remaining": "4" },
        }),
      );
      const wallet = makeWallet();
      const provider = safeToCallActionProvider({ useFreeTier: true });

      const result = JSON.parse(
        await provider.checkContractBeforeSend(wallet, { address: CONTRACT, chainId: 1 }),
      );
      await provider.checkContractBeforeSend(wallet, { address: CONTRACT, chainId: 1 });

      const day = utcDay();
      expect(wallet.signMessage).toHaveBeenCalledTimes(1);
      expect(wallet.signMessage).toHaveBeenCalledWith(`SafeToCall free tier|${WALLET}|${day}`);
      expect(mockFetch.mock.calls[0][1].headers["X-SafeToCall-Free"]).toBe(
        `${WALLET}:${day}:0xsig`,
      );
      expect(result.free_tier_remaining_today).toBe(4);
    });

    it("reports a signing failure when the server then asks for payment", async () => {
      mockFetch.mockImplementation(async () => makeResponse({ status: 402, body: {} }));
      const wallet = makeWallet();
      (wallet.signMessage as jest.Mock).mockRejectedValue(new Error("signing not supported"));

      const result = JSON.parse(
        await safeToCallActionProvider({ useFreeTier: true }).checkContractBeforeSend(wallet, {
          address: CONTRACT,
          chainId: 1,
        }),
      );

      expect(result.status).toBe(402);
      expect(result.freeTierRejected).toBe("signing not supported");
      expect(mockFetch.mock.calls[0][1].headers["X-SafeToCall-Free"]).toBeUndefined();
    });
  });

  describe("payWithWallet", () => {
    it("pays through an x402 client capped at maxPaymentUsdc on the wallet's network", async () => {
      mockPayingFetch.mockResolvedValue(makeResponse({ status: 200, body: ANSWER }));
      const wallet = makeWallet({ networkId: "base-mainnet", chainId: "8453" });

      const result = JSON.parse(
        await safeToCallActionProvider({
          payWithWallet: true,
          maxPaymentUsdc: 0.03,
        }).checkContractBeforeSend(wallet, { address: CONTRACT, chainId: 1 }),
      );

      expect(result.verdict).toBe("no_flags_found");
      expect(mockX402Client.setSpendControls).toHaveBeenCalledWith({ maxAmountPerPayment: 0.03 });
      expect(registerExactEvmScheme).toHaveBeenCalledTimes(1);
      expect(wrapFetchWithPayment).toHaveBeenCalledTimes(1);
      expect(mockPayingFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch).not.toHaveBeenCalled();

      const policy = mockX402Client.registerPolicy.mock.calls[0][0];
      const option = {
        scheme: "exact",
        network: "eip155:8453",
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        payTo: "0x00c8dB9fa4CD4775CfB7B8A0EEec28e9e714574d",
      };
      const sepolia = { ...option, network: "eip155:84532" };
      const v1 = { ...option, network: "base" };
      expect(policy(2, [option, sepolia, v1])).toEqual([option]);
      expect(policy(1, [option, sepolia, v1])).toEqual([v1]);
      expect(policy(3, [option, sepolia, v1])).toEqual([]);
    });

    it("rejects an invalid payment cap without throwing", async () => {
      const result = JSON.parse(
        await safeToCallActionProvider({
          payWithWallet: true,
          maxPaymentUsdc: -1,
        }).checkContractBeforeSend(makeWallet(), { address: CONTRACT, chainId: 1 }),
      );

      expect(result.error).toBe(true);
      expect(result.details).toContain("Invalid maxPaymentUsdc");
      expect(mockPayingFetch).not.toHaveBeenCalled();
    });
  });

  describe("action metadata", () => {
    it("exposes one action with a factual description", () => {
      const actions = new SafeToCallActionProvider().getActions(makeWallet());

      expect(actions).toHaveLength(1);
      expect(actions[0].name).toBe("SafeToCallActionProvider_check_contract_before_send");
      expect(actions[0].description).not.toMatch(/\b(always|must|should|prefer|recommend)\b/i);
      expect(actions[0].description).not.toMatch(/\bsafe\b/i);
    });

    it("validates the input schema", () => {
      expect(CheckContractBeforeSendSchema.safeParse({ address: CONTRACT }).success).toBe(true);
      expect(CheckContractBeforeSendSchema.safeParse({ address: "0x123" }).success).toBe(false);
      expect(
        CheckContractBeforeSendSchema.safeParse({ address: CONTRACT, days: 366 }).success,
      ).toBe(false);
      expect(
        CheckContractBeforeSendSchema.safeParse({ address: CONTRACT, chainId: 1.5 }).success,
      ).toBe(false);
    });
  });

  describe("supportsNetwork", () => {
    it("supports EVM networks only", () => {
      const provider = safeToCallActionProvider();
      expect(provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-mainnet" })).toBe(
        true,
      );
      expect(provider.supportsNetwork({ protocolFamily: "svm", networkId: "solana-mainnet" })).toBe(
        false,
      );
    });
  });
});
