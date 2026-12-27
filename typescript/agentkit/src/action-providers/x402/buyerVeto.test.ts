import { EvmWalletProvider } from "../../wallet-providers";
import { X402Config, x402ActionProvider } from "./index";

const url = "https://api.example.com/report";
const terms = {
  scheme: "exact",
  network: "eip155:8453",
  amount: "5000",
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  payTo: "0x2222222222222222222222222222222222222222",
  maxTimeoutSeconds: 60,
  extra: { name: "USD Coin", version: "2" },
};
const request = {
  url,
  method: "GET" as const,
  queryParams: { region: "west" },
  body: null,
  headers: null,
  selectedPaymentOption: { ...terms, maxAmountRequired: null, price: null },
};

describe.each(["retryWithX402", "makeHttpRequestWithX402"] as const)("%s buyer veto", action => {
  const signTypedData = jest.fn().mockRejectedValue(new Error("signer boundary"));
  const wallet = Object.assign(Object.create(EvmWalletProvider.prototype), {
    getNetwork: () => ({ protocolFamily: "evm", networkId: "base-mainnet" }),
    toSigner: () => ({ address: "0x1111111111111111111111111111111111111111", signTypedData }),
  });
  const run = (beforeX402Payment?: X402Config["beforeX402Payment"]) =>
    x402ActionProvider({ registeredServices: [url], beforeX402Payment })[action](wallet, request);

  beforeEach(() => {
    signTypedData.mockClear();
    const challenge = {
      x402Version: 2,
      resource: { url: "https://other.example.com/" },
      accepts: [terms],
    };
    jest.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(null, {
          status: 402,
          headers: {
            "payment-required": Buffer.from(JSON.stringify(challenge)).toString("base64"),
          },
        }),
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it("passes the request URL and selected terms and stops before signing or retrying", async () => {
    const veto = jest.fn().mockResolvedValue({ abort: true, reason: "policy denied" });
    expect(await run(veto)).toContain("policy denied");
    expect(veto).toHaveBeenCalledTimes(1);
    expect(veto).toHaveBeenCalledWith({
      url: url + "?region=west",
      method: "GET",
      context: expect.objectContaining({ selectedRequirements: expect.objectContaining(terms) }),
    });
    expect(signTypedData).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("fails closed on exceptions without reflecting their contents", async () => {
    const result = await run(async () => {
      throw new Error("internal failure detail");
    });
    expect(result).toContain("Buyer policy check failed");
    expect(result).not.toContain("internal failure detail");
    expect(signTypedData).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed decisions from untyped applications", async () => {
    expect(await run(jest.fn().mockResolvedValue(false))).toContain("Buyer policy check failed");
    expect(signTypedData).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps SDK terms isolated and reaches only a fake signer on continuation", async () => {
    const result = await run(async ({ context }) => {
      context.selectedRequirements.amount = "8000";
    });
    expect(result).toContain("signer boundary");
    expect(signTypedData).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({ value: BigInt(terms.amount) }),
      }),
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("never invokes the policy on a free response", async () => {
    jest.mocked(fetch).mockResolvedValueOnce(new Response("free"));
    const policy = jest.fn();
    await run(policy);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(policy).not.toHaveBeenCalled();
    expect(signTypedData).not.toHaveBeenCalled();
  });

  it("retains the provider cap even if the application would allow payment", async () => {
    const provider = x402ActionProvider({
      registeredServices: [url],
      maxPaymentUsdc: 0.001,
      beforeX402Payment: async () => undefined,
    });
    const result = await provider[action](wallet, request);
    expect(JSON.parse(result).error).toBe(true);
    expect(signTypedData).not.toHaveBeenCalled();
    expect(jest.mocked(fetch).mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("leaves the default path unchanged without a policy", async () => {
    expect(await run()).toContain("signer boundary");
    expect(signTypedData).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
