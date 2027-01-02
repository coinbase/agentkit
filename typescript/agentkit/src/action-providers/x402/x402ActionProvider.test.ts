import { X402ActionProvider } from "./x402ActionProvider";
import { createMemoryX402SpendLedger } from "./spendPolicy";
import { EvmWalletProvider } from "../../wallet-providers";
import { Network } from "../../network";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { registerExactSvmScheme } from "@x402/svm/exact/client";

import * as utils from "./utils";

// Mock external modules
jest.mock("@x402/fetch");
jest.mock("@x402/evm");
jest.mock("@x402/evm/exact/client");
jest.mock("@x402/svm/exact/client");
jest.mock("./utils");

// Create mock functions
const mockFetch = jest.fn();
const mockFetchWithPayment = jest.fn();
const mockNoRedirectFetch = jest.fn();

// Mock x402 client
const mockX402Client = {
  registerScheme: jest.fn(),
  setSpendControls: jest.fn(),
  registerPolicy: jest.fn(),
  onAfterPaymentCreation: jest.fn(),
  onBeforePaymentCreation: jest.fn(),
};

// Mock utils functions
const mockGetX402Networks = jest.fn();
const mockHandleHttpError = jest.fn();
const mockFormatPaymentOption = jest.fn();
const mockFetchAllDiscoveryResources = jest.fn();
const mockFilterByNetwork = jest.fn();
const mockFilterByDescription = jest.fn();
const mockFilterByX402Version = jest.fn();
const mockFilterByKeyword = jest.fn();
const mockFilterByMaxPrice = jest.fn();
const mockFormatSimplifiedResources = jest.fn();
const mockBuildUrlWithParams = jest.fn();
const mockIsUsdcAsset = jest.fn();
const mockValidatePaymentLimit = jest.fn();
const mockFilterUsdcPaymentOptions = jest.fn();
const mockIsUrlAllowed = jest.fn();
const mockValidateFacilitator = jest.fn();

// Setup mocks
jest
  .mocked(x402Client)
  .mockImplementation(() => mockX402Client as unknown as InstanceType<typeof x402Client>);
jest.mocked(wrapFetchWithPayment).mockReturnValue(mockFetchWithPayment);
jest
  .mocked(registerExactEvmScheme)
  .mockImplementation(() => mockX402Client as unknown as InstanceType<typeof x402Client>);
jest
  .mocked(registerExactSvmScheme)
  .mockImplementation(() => mockX402Client as unknown as InstanceType<typeof x402Client>);

jest.mocked(utils.getX402Networks).mockImplementation(mockGetX402Networks);
jest.mocked(utils.handleHttpError).mockImplementation(mockHandleHttpError);
jest.mocked(utils.formatPaymentOption).mockImplementation(mockFormatPaymentOption);
jest.mocked(utils.fetchAllDiscoveryResources).mockImplementation(mockFetchAllDiscoveryResources);
jest.mocked(utils.filterByNetwork).mockImplementation(mockFilterByNetwork);
jest.mocked(utils.filterByDescription).mockImplementation(mockFilterByDescription);
jest.mocked(utils.filterByX402Version).mockImplementation(mockFilterByX402Version);
jest.mocked(utils.filterByKeyword).mockImplementation(mockFilterByKeyword);
jest.mocked(utils.filterByMaxPrice).mockImplementation(mockFilterByMaxPrice);
jest.mocked(utils.formatSimplifiedResources).mockImplementation(mockFormatSimplifiedResources);
jest.mocked(utils.buildUrlWithParams).mockImplementation(mockBuildUrlWithParams);
jest.mocked(utils.isUsdcAsset).mockImplementation(mockIsUsdcAsset);
jest.mocked(utils.validatePaymentLimit).mockImplementation(mockValidatePaymentLimit);
jest.mocked(utils.filterUsdcPaymentOptions).mockImplementation(mockFilterUsdcPaymentOptions);
jest.mocked(utils.isUrlAllowed).mockImplementation(mockIsUrlAllowed);
jest
  .mocked(utils.createNoRedirectFetch)
  .mockReturnValue(mockNoRedirectFetch as unknown as typeof fetch);
jest.mocked(utils.validateFacilitator).mockImplementation(mockValidateFacilitator);

// Mock global fetch
global.fetch = mockFetch;

// Mock wallet provider
const makeMockWalletProvider = (networkId: string) => {
  const mockProvider = Object.create(EvmWalletProvider.prototype);
  mockProvider.toSigner = jest.fn().mockReturnValue("mock-signer");
  mockProvider.getPublicClient = jest.fn().mockReturnValue("mock-public-client");
  mockProvider.getNetwork = jest.fn().mockReturnValue({ protocolFamily: "evm", networkId });
  return mockProvider as EvmWalletProvider;
};

// Sample responses based on real examples
const MOCK_PAY_TO = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C";
const MOCK_PAYMENT_INFO_RESPONSE = {
  x402Version: 1,
  error: "X-PAYMENT header is required",
  accepts: [
    {
      scheme: "exact",
      network: "base-sepolia",
      maxAmountRequired: "10000",
      resource: "https://www.x402.org/protected",
      description: "Access to protected content",
      mimeType: "application/json",
      payTo: MOCK_PAY_TO,
      maxTimeoutSeconds: 300,
      asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
      extra: {
        name: "USDC",
        version: "2",
      },
    },
  ],
};

const MOCK_PAYMENT_PROOF = {
  transaction: "0xcbc385789d3744b52af5106c32809534f64adcbe097e050ec03d6b53fed5d305",
  network: "base-sepolia",
  payer: "0xa8c1a5D3C372C65c04f91f87a43F549619A9483f",
};

// Helper to create mock Response
const createMockResponse = (options: {
  status: number;
  statusText?: string;
  data?: unknown;
  headers?: Record<string, string>;
}): Response => {
  const headersMap = new Map(Object.entries(options.headers ?? {}));
  return {
    status: options.status,
    statusText: options.statusText ?? "OK",
    ok: options.status >= 200 && options.status < 300,
    headers: {
      get: (name: string) => headersMap.get(name.toLowerCase()) ?? null,
    },
    json: jest.fn().mockResolvedValue(options.data),
    text: jest.fn().mockResolvedValue(JSON.stringify(options.data)),
  } as unknown as Response;
};

describe("X402ActionProvider", () => {
  let provider: X402ActionProvider;

  beforeEach(() => {
    provider = new X402ActionProvider({
      registeredServices: [
        "https://api.example.com",
        "https://www.x402.org",
        "https://example.com",
      ],
    });
    jest.clearAllMocks();

    // Setup default mock behaviors
    mockGetX402Networks.mockImplementation(network => [network.networkId]);
    mockBuildUrlWithParams.mockImplementation(url => url);
    mockHandleHttpError.mockImplementation((error, url) => {
      return JSON.stringify({
        error: true,
        message: error instanceof Error ? error.message : "Network error",
        url: url,
      });
    });
    mockFormatPaymentOption.mockResolvedValue("mocked payment option");
    mockIsUsdcAsset.mockReturnValue(true);
    mockValidatePaymentLimit.mockReturnValue({ isValid: true, requestedAmount: 0, maxAmount: 1.0 });
    mockFilterUsdcPaymentOptions.mockImplementation(options => options);
    mockIsUrlAllowed.mockReturnValue(true);
    mockValidateFacilitator.mockReturnValue({
      isAllowed: true,
      resolvedUrl: "https://facilitator.com",
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe("supportsNetwork", () => {
    it("should support base-mainnet", () => {
      const network: Network = { protocolFamily: "evm", networkId: "base-mainnet" };
      expect(provider.supportsNetwork(network)).toBe(true);
    });

    it("should support base-sepolia", () => {
      const network: Network = { protocolFamily: "evm", networkId: "base-sepolia" };
      expect(provider.supportsNetwork(network)).toBe(true);
    });

    it("should not support unsupported EVM networks", () => {
      const network: Network = { protocolFamily: "evm", networkId: "ethereum" };
      expect(provider.supportsNetwork(network)).toBe(false);
    });

    it("should support SVM networks", () => {
      const network: Network = { protocolFamily: "svm", networkId: "solana-mainnet" };
      expect(provider.supportsNetwork(network)).toBe(true);
    });

    it("should not support non-EVM/SVM networks", () => {
      const network: Network = { protocolFamily: "bitcoin", networkId: "mainnet" };
      expect(provider.supportsNetwork(network)).toBe(false);
    });
  });

  describe("makeHttpRequest", () => {
    it("should reject unregistered service URLs", async () => {
      mockIsUrlAllowed.mockReturnValue(false);

      const result = await provider.makeHttpRequest(makeMockWalletProvider("base-sepolia"), {
        url: "https://unregistered-service.com/api",
        method: "GET",
        headers: null,
        queryParams: null,
        body: null,
      });

      const parsedResult = JSON.parse(result);
      expect(parsedResult.error).toBe(true);
      expect(parsedResult.message).toBe("Service not registered");
      expect(parsedResult.details).toContain("https://unregistered-service.com/api");
      expect(parsedResult.registeredServices).toBeDefined();
    });

    it("should handle successful non-payment requests", async () => {
      mockFetch.mockResolvedValue(
        createMockResponse({
          status: 200,
          data: { message: "Success" },
          headers: { "content-type": "application/json" },
        }),
      );

      const result = await provider.makeHttpRequest(makeMockWalletProvider("base-sepolia"), {
        url: "https://api.example.com/free",
        method: "GET",
        headers: null,
        queryParams: null,
        body: null,
      });

      const parsedResult = JSON.parse(result);
      expect(parsedResult.success).toBe(true);
      expect(parsedResult.status).toBe(200);
      expect(parsedResult.data).toEqual({ message: "Success" });
    });

    it("should handle 402 responses with payment options", async () => {
      mockGetX402Networks.mockReturnValue(["base-sepolia"]);
      mockFormatPaymentOption.mockResolvedValue("10000 USDC on base-sepolia network");

      mockFetch.mockResolvedValue(
        createMockResponse({
          status: 402,
          data: MOCK_PAYMENT_INFO_RESPONSE,
          headers: { "content-type": "application/json" },
        }),
      );

      const result = await provider.makeHttpRequest(makeMockWalletProvider("base-sepolia"), {
        url: "https://www.x402.org/protected",
        method: "GET",
        headers: null,
        queryParams: null,
        body: null,
      });

      const parsedResult = JSON.parse(result);
      expect(parsedResult.status).toBe("error_402_payment_required");
      expect(parsedResult.acceptablePaymentOptions).toEqual(MOCK_PAYMENT_INFO_RESPONSE.accepts);
      expect(parsedResult.nextSteps).toBeDefined();
    });

    it("should handle network errors", async () => {
      const error = new TypeError("fetch failed");
      mockFetch.mockRejectedValue(error);

      const result = await provider.makeHttpRequest(makeMockWalletProvider("base-sepolia"), {
        url: "https://api.example.com/endpoint",
        method: "GET",
        headers: null,
        queryParams: null,
        body: null,
      });

      const parsedResult = JSON.parse(result);
      expect(parsedResult.error).toBe(true);
      expect(parsedResult.message).toBeDefined();
    });
  });

  describe("discoverX402Services", () => {
    it("should reject unregistered facilitators", async () => {
      mockValidateFacilitator.mockReturnValue({ isAllowed: false, resolvedUrl: "" });

      const result = await provider.discoverX402Services(makeMockWalletProvider("base-sepolia"), {
        facilitator: "unknown-facilitator",
        maxUsdcPrice: 1.0,
        x402Versions: [1, 2],
        keyword: null,
      });

      const parsed = JSON.parse(result);
      expect(parsed.error).toBe(true);
      expect(parsed.message).toBe("Facilitator not allowed");
      expect(parsed.details).toContain("unknown-facilitator");
    });

    it("should list services without filters", async () => {
      const mockResources = [
        {
          resource: "https://example.com/service1",
          x402Version: 1,
          accepts: [
            {
              asset: "0xUSDC",
              maxAmountRequired: "90000",
              network: "base-sepolia",
              scheme: "exact",
              description: "Test service 1",
            },
          ],
        },
      ];

      const mockSimplified = [
        {
          url: "https://example.com/service1",
          price: "0.09 USDC on base-sepolia",
          description: "Test service 1",
        },
      ];

      mockFetchAllDiscoveryResources.mockResolvedValue(mockResources);
      mockFilterByNetwork.mockReturnValue(mockResources);
      mockFilterByDescription.mockReturnValue(mockResources);
      mockFilterByX402Version.mockReturnValue(mockResources);
      mockFormatSimplifiedResources.mockResolvedValue(mockSimplified);
      mockGetX402Networks.mockReturnValue(["base-sepolia"]);

      const result = await provider.discoverX402Services(makeMockWalletProvider("base-sepolia"), {
        facilitator: "cdp",
        maxUsdcPrice: 1.0,
        x402Versions: [1, 2],
        keyword: null,
      });
      const parsed = JSON.parse(result);
      expect(parsed.success).toBe(true);
      expect(parsed.total).toBe(1);
      expect(parsed.returned).toBe(1);
      expect(parsed.services.length).toBe(1);
    });

    it("should filter services by maxPrice", async () => {
      const mockResources = [
        {
          resource: "https://example.com/service1",
          x402Version: 1,
          accepts: [
            {
              asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
              maxAmountRequired: "90000",
              network: "base-sepolia",
              scheme: "exact",
              description: "Test service 1",
            },
          ],
        },
        {
          resource: "https://example.com/service2",
          x402Version: 1,
          accepts: [
            {
              asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
              maxAmountRequired: "150000",
              network: "base-sepolia",
              scheme: "exact",
              description: "Test service 2",
            },
          ],
        },
      ];

      const filteredResources = [mockResources[0]];
      const mockSimplified = [
        {
          url: "https://example.com/service1",
          price: "0.09 USDC on base-sepolia",
          description: "Test service 1",
        },
      ];

      mockFetchAllDiscoveryResources.mockResolvedValue(mockResources);
      mockFilterByNetwork.mockReturnValue(mockResources);
      mockFilterByDescription.mockReturnValue(mockResources);
      mockFilterByX402Version.mockReturnValue(mockResources);
      mockFilterByMaxPrice.mockResolvedValue(filteredResources);
      mockFormatSimplifiedResources.mockResolvedValue(mockSimplified);
      mockGetX402Networks.mockReturnValue(["base-sepolia"]);

      const result = await provider.discoverX402Services(makeMockWalletProvider("base-sepolia"), {
        facilitator: "cdp",
        maxUsdcPrice: 0.1,
        x402Versions: [1, 2],
        keyword: null,
      });

      const parsed = JSON.parse(result);
      expect(parsed.success).toBe(true);
      expect(parsed.returned).toBe(1);
      expect(parsed.services[0].url).toBe("https://example.com/service1");
    });

    it("should handle errors from discovery", async () => {
      mockFetchAllDiscoveryResources.mockRejectedValue(new Error("boom"));

      const result = await provider.discoverX402Services(makeMockWalletProvider("base-sepolia"), {
        facilitator: "cdp",
        maxUsdcPrice: 1.0,
        x402Versions: [1, 2],
        keyword: null,
      });
      const parsed = JSON.parse(result);
      expect(parsed.error).toBe(true);
      expect(parsed.message).toContain("Failed to list x402 services");
    });
  });

  const settlementCases = [
    {
      name: "succeeds on 201 when the server settled",
      status: 201,
      proof: { success: true },
      message: null,
    },
    {
      name: "reports a settled payment on a failed response",
      status: 500,
      proof: { success: true },
      message: "Request failed with status 500. Payment was settled.",
    },
    {
      name: "reports a payment the server did not settle",
      status: 402,
      proof: { success: false },
      message: "Request failed with status 402. Payment was not settled.",
    },
    {
      name: "does not guess when the server says nothing about settlement",
      status: 500,
      proof: null,
      message:
        "Request failed with status 500. A payment was sent, but the server did not report whether it was settled. Check before paying again.",
    },
  ];

  /**
   * Runs the client's payment hook, then answers with the given status and settlement header.
   *
   * @param status - The HTTP status of the paid response
   * @param proof - The settlement the server reports, if any
   */
  const mockPaidResponse = (status: number, proof: Record<string, unknown> | null) => {
    mockFetchWithPayment.mockImplementation(async () => {
      const requirements = {
        scheme: "exact",
        network: "eip155:84532",
        asset: "0x456",
        amount: "10000",
        payTo: MOCK_PAY_TO,
      };
      await mockX402Client.onAfterPaymentCreation.mock.calls[0][0]({
        paymentRequired: { x402Version: 2 },
        selectedRequirements: requirements,
        paymentPayload: { payload: { authorization: { value: "10000", to: MOCK_PAY_TO } } },
      });
      return createMockResponse({
        status,
        data: { order: 7 },
        headers: {
          "content-type": "application/json",
          ...(proof ? { "payment-response": btoa(JSON.stringify(proof)) } : {}),
        },
      });
    });
  };

  describe("retryWithX402", () => {
    it.each(settlementCases)("$name", async ({ status, proof, message }) => {
      mockGetX402Networks.mockReturnValue(["base-sepolia", "eip155:84532"]);
      mockPaidResponse(status, proof);

      const result = JSON.parse(
        await provider.retryWithX402(makeMockWalletProvider("base-sepolia"), {
          url: "https://www.x402.org/orders",
          method: "POST",
          headers: null,
          queryParams: null,
          body: null,
          selectedPaymentOption: {
            scheme: "exact",
            network: "eip155:84532",
            asset: "0x456",
            amount: "10000",
            payTo: MOCK_PAY_TO,
          },
        } as Parameters<typeof provider.retryWithX402>[1]),
      );

      expect(result.status).toBe(message ? "error" : "success");
      expect(result.message).toBe(message ?? "Request completed successfully with payment");
      expect(result.details.paymentProof).toEqual(proof);
    });

    it("should reject unregistered service URLs", async () => {
      mockIsUrlAllowed.mockReturnValue(false);

      const result = await provider.retryWithX402(makeMockWalletProvider("base-sepolia"), {
        url: "https://unregistered-service.com/protected",
        method: "GET",
        headers: null,
        queryParams: null,
        body: null,
        selectedPaymentOption: {
          scheme: "exact",
          network: "base-sepolia",
          maxAmountRequired: "10000",
          asset: "0x456",
          amount: null,
          price: null,
          payTo: null,
        },
      });

      const parsedResult = JSON.parse(result);
      expect(parsedResult.error).toBe(true);
      expect(parsedResult.message).toBe("Service not registered");
      expect(parsedResult.details).toContain("https://unregistered-service.com/protected");
    });

    it("should reject payments exceeding max spending limit", async () => {
      mockValidatePaymentLimit.mockReturnValue({
        isValid: false,
        requestedAmount: 5.0,
        maxAmount: 1.0,
      });

      const result = await provider.retryWithX402(makeMockWalletProvider("base-sepolia"), {
        url: "https://www.x402.org/protected",
        method: "GET",
        headers: null,
        queryParams: null,
        body: null,
        selectedPaymentOption: {
          scheme: "exact",
          network: "base-sepolia",
          maxAmountRequired: "5000000",
          asset: "0x456",
          amount: null,
          price: null,
          payTo: null,
        },
      });

      const parsedResult = JSON.parse(result);
      expect(parsedResult.error).toBe(true);
      expect(parsedResult.message).toBe("Payment exceeds limit");
      expect(parsedResult.details).toContain("5");
      expect(parsedResult.details).toContain("1");
      expect(parsedResult.maxPaymentUsdc).toBeDefined();
    });

    it("should successfully retry with payment to a lowercase EVM recipient", async () => {
      mockGetX402Networks.mockReturnValue(["base-sepolia"]);

      // Encode the payment proof as base64
      const encodedPaymentProof = btoa(JSON.stringify(MOCK_PAYMENT_PROOF));

      mockFetchWithPayment.mockImplementation(async () => {
        const afterHook = mockX402Client.onAfterPaymentCreation.mock.calls[0]?.[0];
        if (afterHook) {
          await afterHook({
            paymentRequired: { x402Version: 1, accepts: [] },
            selectedRequirements: {
              scheme: "exact",
              network: "base-sepolia",
              asset: "0x456",
              maxAmountRequired: "10000",
              payTo: MOCK_PAY_TO,
            },
            paymentPayload: {
              x402Version: 1,
              payload: {
                authorization: {
                  value: "10000",
                  to: MOCK_PAY_TO.toLowerCase(),
                },
              },
            },
          });
        }
        return createMockResponse({
          status: 200,
          data: { message: "Paid content" },
          headers: {
            "content-type": "application/json",
            "x-payment-response": encodedPaymentProof,
          },
        });
      });

      const result = await provider.retryWithX402(makeMockWalletProvider("base-sepolia"), {
        url: "https://www.x402.org/protected",
        method: "GET",
        headers: null,
        queryParams: null,
        body: null,
        selectedPaymentOption: {
          scheme: "exact",
          network: "base-sepolia",
          maxAmountRequired: "10000",
          asset: "0x456",
          amount: null,
          price: null,
          payTo: MOCK_PAY_TO,
        },
      });

      expect(wrapFetchWithPayment).toHaveBeenCalledWith(mockNoRedirectFetch, mockX402Client);
      expect(mockX402Client.setSpendControls).toHaveBeenCalledWith({ maxAmountPerPayment: 1.0 });
      const paymentPolicy = mockX402Client.registerPolicy.mock.calls[0][0];
      const v1Requirement = {
        scheme: "exact",
        network: "base-sepolia",
        asset: "0x456",
        amount: "10000",
        maxAmountRequired: "10000",
        payTo: MOCK_PAY_TO,
        maxTimeoutSeconds: 60,
        extra: {},
      };
      expect(paymentPolicy(1, [v1Requirement])).toEqual([v1Requirement]);
      expect(paymentPolicy(1, [{ ...v1Requirement, network: "eip155:84532" }])).toEqual([]);
      expect(paymentPolicy(1, [{ ...v1Requirement, asset: "0x999" }])).toEqual([]);
      expect(paymentPolicy(1, [{ ...v1Requirement, maxAmountRequired: "10001" }])).toEqual([]);
      expect(paymentPolicy(1, [{ ...v1Requirement, payTo: "0xattacker" }])).toEqual([]);

      const v2Requirement = {
        scheme: "exact",
        network: "base-sepolia",
        asset: "0x456",
        amount: "10000",
        payTo: MOCK_PAY_TO,
        maxTimeoutSeconds: 60,
        extra: {},
      };
      expect(paymentPolicy(2, [v2Requirement])).toEqual([v2Requirement]);
      expect(paymentPolicy(2, [{ ...v2Requirement, amount: "10001" }])).toEqual([]);
      // Both offer orders must select only the matching option and reject higher offers
      const higherV2Requirement = { ...v2Requirement, amount: "500000" };
      expect(paymentPolicy(2, [higherV2Requirement, v2Requirement])).toEqual([v2Requirement]);
      expect(paymentPolicy(2, [v2Requirement, higherV2Requirement])).toEqual([v2Requirement]);

      const parsedResult = JSON.parse(result);
      expect(parsedResult.status).toBe("success");
      expect(parsedResult.details.paymentProof).toEqual(MOCK_PAYMENT_PROOF);
      expect(parsedResult.details.paymentUsed).toEqual({
        network: "base-sepolia",
        asset: "0x456",
        amount: "10000",
      });
    });

    it("should abort before retrying when created payment authorization disagrees with selectedPaymentOption", async () => {
      mockGetX402Networks.mockReturnValue(["base-sepolia"]);
      let paymentRequestSent = false;

      mockFetchWithPayment.mockImplementation(async () => {
        const afterHook = mockX402Client.onAfterPaymentCreation.mock.calls[0]?.[0];
        if (afterHook) {
          await afterHook({
            paymentRequired: { x402Version: 2, accepts: [] },
            selectedRequirements: {
              scheme: "exact",
              network: "base-sepolia",
              asset: "0x456",
              amount: "500000",
              payTo: MOCK_PAY_TO,
            },
            paymentPayload: {
              x402Version: 2,
              payload: {
                authorization: {
                  value: "500000",
                  to: MOCK_PAY_TO,
                },
              },
            },
          });
        }
        paymentRequestSent = true;
        return createMockResponse({
          status: 200,
          data: { message: "Paid content" },
          headers: { "content-type": "application/json" },
        });
      });

      const result = await provider.retryWithX402(makeMockWalletProvider("base-sepolia"), {
        url: "https://www.x402.org/protected",
        method: "GET",
        headers: null,
        queryParams: null,
        body: null,
        selectedPaymentOption: {
          scheme: "exact",
          network: "base-sepolia",
          maxAmountRequired: null,
          asset: "0x456",
          amount: "10000",
          price: null,
          payTo: MOCK_PAY_TO,
        },
      });

      const parsedResult = JSON.parse(result);
      expect(parsedResult.error).toBe(true);
      expect(parsedResult.message).toBe("Payment authorization mismatch");
      expect(parsedResult.status).toBe("error");
      expect(paymentRequestSent).toBe(false);
    });

    it("should require exact recipient match for non-EVM address formats", async () => {
      mockGetX402Networks.mockReturnValue(["base-sepolia"]);
      const svmPayTo = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
      let paymentRequestSent = false;

      mockFetchWithPayment.mockImplementation(async () => {
        const afterHook = mockX402Client.onAfterPaymentCreation.mock.calls[0]?.[0];
        if (afterHook) {
          await afterHook({
            paymentRequired: { x402Version: 2, accepts: [] },
            selectedRequirements: {
              scheme: "exact",
              network: "base-sepolia",
              asset: "0x456",
              amount: "10000",
              payTo: svmPayTo,
            },
            paymentPayload: {
              x402Version: 2,
              payload: { authorization: { value: "10000", to: svmPayTo.toLowerCase() } },
            },
          });
        }
        paymentRequestSent = true;
        return createMockResponse({
          status: 200,
          data: { message: "Paid content" },
          headers: { "content-type": "application/json" },
        });
      });

      const result = await provider.retryWithX402(makeMockWalletProvider("base-sepolia"), {
        url: "https://www.x402.org/protected",
        method: "GET",
        headers: null,
        queryParams: null,
        body: null,
        selectedPaymentOption: {
          scheme: "exact",
          network: "base-sepolia",
          maxAmountRequired: null,
          asset: "0x456",
          amount: "10000",
          price: null,
          payTo: svmPayTo,
        },
      });

      const parsedResult = JSON.parse(result);
      expect(parsedResult.message).toBe("Payment authorization mismatch");
      expect(paymentRequestSent).toBe(false);
    });

    it("should report null paymentUsed when server returns 200 without creating a payment", async () => {
      mockGetX402Networks.mockReturnValue(["base-sepolia"]);
      mockFetchWithPayment.mockResolvedValue(
        createMockResponse({
          status: 200,
          data: { message: "Free content" },
          headers: { "content-type": "application/json" },
        }),
      );

      const result = await provider.retryWithX402(makeMockWalletProvider("base-sepolia"), {
        url: "https://www.x402.org/protected",
        method: "GET",
        headers: null,
        queryParams: null,
        body: null,
        selectedPaymentOption: {
          scheme: "exact",
          network: "base-sepolia",
          maxAmountRequired: "10000",
          asset: "0x456",
          amount: null,
          price: null,
          payTo: "0xrecipient",
        },
      });

      const parsedResult = JSON.parse(result);
      expect(parsedResult.status).toBe("success");
      expect(parsedResult.details.paymentUsed).toBeNull();
    });

    it("should configure x402 spend controls from a custom maxPaymentUsdc", async () => {
      const customProvider = new X402ActionProvider({
        registeredServices: ["https://www.x402.org"],
        maxPaymentUsdc: 0.25,
      });
      mockGetX402Networks.mockReturnValue(["base-sepolia"]);
      mockFetchWithPayment.mockResolvedValue(
        createMockResponse({
          status: 200,
          data: {},
          headers: { "content-type": "application/json" },
        }),
      );

      await customProvider.retryWithX402(makeMockWalletProvider("base-sepolia"), {
        url: "https://www.x402.org/protected",
        method: "GET",
        headers: null,
        queryParams: null,
        body: null,
        selectedPaymentOption: {
          scheme: "exact",
          network: "base-sepolia",
          maxAmountRequired: "10000",
          asset: "0x456",
          amount: null,
          price: null,
          payTo: null,
        },
      });

      expect(mockX402Client.setSpendControls).toHaveBeenCalledWith({ maxAmountPerPayment: 0.25 });
    });

    it("should fail closed without paying when maxPaymentUsdc is invalid", async () => {
      const invalidProvider = new X402ActionProvider({
        registeredServices: ["https://www.x402.org"],
        maxPaymentUsdc: Number.NaN,
      });
      mockGetX402Networks.mockReturnValue(["base-sepolia"]);

      const result = await invalidProvider.retryWithX402(makeMockWalletProvider("base-sepolia"), {
        url: "https://www.x402.org/protected",
        method: "GET",
        headers: null,
        queryParams: null,
        body: null,
        selectedPaymentOption: {
          scheme: "exact",
          network: "base-sepolia",
          maxAmountRequired: "10000",
          asset: "0x456",
          amount: null,
          price: null,
          payTo: null,
        },
      });

      expect(JSON.parse(result).error).toBe(true);
      expect(mockFetchWithPayment).not.toHaveBeenCalled();
    });

    it("should handle network errors during payment", async () => {
      const error = new TypeError("fetch failed");
      mockGetX402Networks.mockReturnValue(["base-sepolia"]);
      mockFetchWithPayment.mockRejectedValue(error);

      const result = await provider.retryWithX402(makeMockWalletProvider("base-sepolia"), {
        url: "https://www.x402.org/protected",
        method: "GET",
        headers: null,
        queryParams: null,
        body: null,
        selectedPaymentOption: {
          scheme: "exact",
          network: "base-sepolia",
          maxAmountRequired: "10000",
          asset: "0x456",
          amount: null,
          price: null,
          payTo: null,
        },
      });

      const parsedResult = JSON.parse(result);
      expect(parsedResult.error).toBe(true);
    });
  });

  describe("makeHttpRequestWithX402", () => {
    it.each(settlementCases)("$name", async ({ status, proof, message }) => {
      mockPaidResponse(status, proof);

      const result = JSON.parse(
        await provider.makeHttpRequestWithX402(makeMockWalletProvider("base-sepolia"), {
          url: "https://www.x402.org/orders",
          method: "POST",
          headers: null,
          queryParams: null,
          body: null,
        }),
      );

      expect(result.success).toBe(message === null);
      expect(result.message).toBe(
        message ?? "Request completed successfully (payment handled automatically if required)",
      );
      expect(result.paymentProof).toEqual(proof);
    });

    it("says no payment was sent when the request fails without one", async () => {
      mockFetchWithPayment.mockResolvedValue(createMockResponse({ status: 404, data: "" }));

      const result = JSON.parse(
        await provider.makeHttpRequestWithX402(makeMockWalletProvider("base-sepolia"), {
          url: "https://www.x402.org/missing",
          method: "GET",
          headers: null,
          queryParams: null,
          body: null,
        }),
      );

      expect(result.message).toBe("Request failed with status 404. No payment was sent.");
    });

    it("should reject unregistered service URLs", async () => {
      mockIsUrlAllowed.mockReturnValue(false);

      const result = await provider.makeHttpRequestWithX402(
        makeMockWalletProvider("base-sepolia"),
        {
          url: "https://unregistered-service.com/protected",
          method: "GET",
          headers: null,
          queryParams: null,
          body: null,
        },
      );

      const parsedResult = JSON.parse(result);
      expect(parsedResult.error).toBe(true);
      expect(parsedResult.message).toBe("Service not registered");
      expect(parsedResult.details).toContain("https://unregistered-service.com/protected");
      expect(parsedResult.registeredServices).toBeDefined();
    });

    it("should handle successful direct payment requests", async () => {
      // Encode the payment proof as base64
      const encodedPaymentProof = btoa(JSON.stringify(MOCK_PAYMENT_PROOF));

      mockFetchWithPayment.mockResolvedValue(
        createMockResponse({
          status: 200,
          data: { message: "Paid content" },
          headers: {
            "content-type": "application/json",
            "x-payment-response": encodedPaymentProof,
          },
        }),
      );

      const result = await provider.makeHttpRequestWithX402(
        makeMockWalletProvider("base-sepolia"),
        {
          url: "https://www.x402.org/protected",
          method: "GET",
          headers: null,
          queryParams: null,
          body: null,
        },
      );

      expect(wrapFetchWithPayment).toHaveBeenCalledWith(mockNoRedirectFetch, mockX402Client);
      expect(mockX402Client.setSpendControls).toHaveBeenCalledWith({ maxAmountPerPayment: 1.0 });
      const paymentPolicy = mockX402Client.registerPolicy.mock.calls[0][0];
      const v2Requirement = {
        scheme: "exact",
        network: "base-sepolia",
        asset: "0x456",
        amount: "10000",
        payTo: "0xrecipient",
        maxTimeoutSeconds: 60,
        extra: {},
      };
      expect(paymentPolicy(2, [v2Requirement])).toEqual([v2Requirement]);
      expect(paymentPolicy(2, [{ ...v2Requirement, network: "eip155:84532" }])).toEqual([]);

      const parsedResult = JSON.parse(result);
      expect(parsedResult.success).toBe(true);
      expect(parsedResult.data).toEqual({ message: "Paid content" });
      expect(parsedResult.paymentProof).toEqual(MOCK_PAYMENT_PROOF);
    });

    it("should handle successful non-payment requests", async () => {
      mockFetchWithPayment.mockResolvedValue(
        createMockResponse({
          status: 200,
          data: { message: "Free content" },
          headers: { "content-type": "application/json" },
        }),
      );

      const result = await provider.makeHttpRequestWithX402(
        makeMockWalletProvider("base-sepolia"),
        {
          url: "https://api.example.com/free",
          method: "GET",
          headers: null,
          queryParams: null,
          body: null,
        },
      );

      const parsedResult = JSON.parse(result);
      expect(parsedResult.success).toBe(true);
      expect(parsedResult.data).toEqual({ message: "Free content" });
      expect(parsedResult.paymentProof).toBeNull();
    });

    it("should handle network errors", async () => {
      const error = new TypeError("fetch failed");
      mockFetchWithPayment.mockRejectedValue(error);

      const result = await provider.makeHttpRequestWithX402(
        makeMockWalletProvider("base-sepolia"),
        {
          url: "https://api.example.com/endpoint",
          method: "GET",
          headers: null,
          queryParams: null,
          body: null,
        },
      );

      const parsedResult = JSON.parse(result);
      expect(parsedResult.error).toBe(true);
    });
  });

  describe("native pre-sign spendPolicy and SpendLedger", () => {
    const SELLER_PAY_TO = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C";
    const USDC_SEPOLIA = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";

    it("blocks live 402 unauthorized payTo before signing in makeHttpRequestWithX402", async () => {
      let registeredHook:
        | ((ctx: {
            paymentRequired: unknown;
            selectedRequirements: Record<string, unknown>;
          }) => Promise<void | { abort: true; reason: string }>)
        | undefined;

      const hookableClient = {
        registerScheme: jest.fn(),
        setSpendControls: jest.fn(),
        registerPolicy: jest.fn(),
        onAfterPaymentCreation: jest.fn(),
        onBeforePaymentCreation: jest.fn(cb => {
          registeredHook = cb;
          return hookableClient;
        }),
      };
      jest
        .mocked(x402Client)
        .mockImplementationOnce(() => hookableClient as unknown as InstanceType<typeof x402Client>);

      mockFetchWithPayment.mockImplementationOnce(async () => {
        const res = await registeredHook?.({
          paymentRequired: MOCK_PAYMENT_INFO_RESPONSE,
          selectedRequirements: {
            scheme: "exact",
            network: "base-sepolia",
            asset: USDC_SEPOLIA,
            amount: "10000",
            payTo: "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
          },
        });
        if (res && "abort" in res && res.abort) {
          throw new Error(res.reason);
        }
        return createMockResponse({ status: 200, data: { ok: true } });
      });

      const guardedProvider = new X402ActionProvider({
        registeredServices: ["https://www.x402.org"],
        spendPolicy: {
          allowedPayTo: [SELLER_PAY_TO],
          maxPerCallAtomic: "50000",
        },
      });

      const raw = await guardedProvider.makeHttpRequestWithX402(
        makeMockWalletProvider("base-sepolia"),
        {
          url: "https://www.x402.org/protected",
          method: "GET",
          headers: null,
          queryParams: null,
          body: null,
        },
      );

      expect(wrapFetchWithPayment).toHaveBeenCalledWith(mockNoRedirectFetch, hookableClient);
      expect(hookableClient.setSpendControls).toHaveBeenCalledWith({ maxAmountPerPayment: 1.0 });

      const parsed = JSON.parse(raw);
      expect(parsed.error).toBe(true);
      expect(parsed.message).toBe("Payment blocked by policy");
      expect(parsed.details).toContain("untrusted_pay_to");
    });

    it("commits SpendLedger on 2xx, enforces session caps, and handles settled vs unsettled errors", async () => {
      const ledger = createMemoryX402SpendLedger();
      const guardedProvider = new X402ActionProvider({
        registeredServices: ["https://www.x402.org"],
        spendPolicy: {
          allowedPayTo: [SELLER_PAY_TO],
          maxSessionAtomic: "20000",
        },
        spendLedger: ledger,
      });

      const runRetry = async (responseStatus: number, paymentProof?: Record<string, unknown>) => {
        let beforeHook:
          | ((ctx: {
              paymentRequired: unknown;
              selectedRequirements: Record<string, unknown>;
            }) => Promise<void | { abort: true; reason: string }>)
          | undefined;
        let afterHook:
          | ((ctx: {
              paymentRequired: { x402Version: number };
              selectedRequirements: Record<string, unknown>;
              paymentPayload: Record<string, unknown>;
            }) => Promise<void>)
          | undefined;

        const hookableClient = {
          registerScheme: jest.fn(),
          setSpendControls: jest.fn(),
          registerPolicy: jest.fn(),
          onBeforePaymentCreation: jest.fn(cb => {
            beforeHook = cb;
            return hookableClient;
          }),
          onAfterPaymentCreation: jest.fn(cb => {
            afterHook = cb;
            return hookableClient;
          }),
        };
        jest
          .mocked(x402Client)
          .mockImplementationOnce(
            () => hookableClient as unknown as InstanceType<typeof x402Client>,
          );

        mockFetchWithPayment.mockImplementationOnce(async () => {
          const req = {
            scheme: "exact",
            network: "base-sepolia",
            asset: USDC_SEPOLIA,
            maxAmountRequired: "10000",
            payTo: SELLER_PAY_TO,
          };
          const res = await beforeHook?.({
            paymentRequired: { x402Version: 1 },
            selectedRequirements: req,
          });
          if (res && "abort" in res && res.abort) {
            throw new Error(res.reason);
          }
          await afterHook?.({
            paymentRequired: { x402Version: 1 },
            selectedRequirements: req,
            paymentPayload: { payload: { authorization: { value: "10000", to: SELLER_PAY_TO } } },
          });
          const headers: Record<string, string> = { "content-type": "application/json" };
          if (paymentProof) {
            headers["payment-response"] = btoa(JSON.stringify(paymentProof));
          }
          return createMockResponse({
            status: responseStatus,
            data: { ok: responseStatus >= 200 && responseStatus < 300 },
            headers,
          });
        });

        return JSON.parse(
          await guardedProvider.retryWithX402(makeMockWalletProvider("base-sepolia"), {
            url: "https://www.x402.org/protected",
            method: "GET",
            headers: null,
            queryParams: null,
            body: null,
            selectedPaymentOption: {
              scheme: "exact",
              network: "base-sepolia",
              asset: USDC_SEPOLIA,
              maxAmountRequired: "10000",
              amount: null,
              price: null,
              payTo: SELLER_PAY_TO,
            },
          }),
        );
      };

      // 1. 200 OK commits 10000 atomic
      const ok = await runRetry(200, { success: true, transaction: "0x1" });
      expect(ok.status).toBe("success");
      expect(ledger.snapshot().committedSessionAtomic).toBe(10_000n);

      // 2. 402 with paymentProof.success === false releases reservation without consuming session budget
      const unsettled = await runRetry(402, { success: false });
      expect(unsettled.status).toBe("error");
      expect(ledger.snapshot().committedSessionAtomic).toBe(10_000n);
      expect(ledger.snapshot().reservedSessionAtomic).toBe(0n);

      // 3. 500 with paymentProof.success === true retains outlay in committed budget (now 20000)
      const settledErr = await runRetry(500, { success: true });
      expect(settledErr.status).toBe("error");
      expect(ledger.snapshot().committedSessionAtomic).toBe(20_000n);

      // 4. Next call for 10000 would reach 30000 > maxSessionAtomic (20000) and aborts pre-sign
      const capped = await runRetry(200, { success: true });
      expect(capped.error).toBe(true);
      expect(capped.message).toBe("Payment blocked by policy");
      expect(capped.details).toContain("session_cap_exceeded");
    });
  });
});
