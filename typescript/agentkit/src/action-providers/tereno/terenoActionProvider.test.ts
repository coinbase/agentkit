import { z } from "zod";
import {
  TerenoCheckContractSchema,
  TerenoCheckTokenLaunchSchema,
  TerenoCheckTokenHoldersSchema,
  TerenoGetTokenMetadataSchema,
  TerenoGetPredictionEvidenceSchema,
  TerenoGetEntityEvidenceSchema,
  TerenoListBountiesSchema,
} from "./schemas";
import { terenoActionProvider, TerenoActionProvider } from "./terenoActionProvider";
import { Network } from "../../network";
import { EvmWalletProvider } from "../../wallet-providers";

const mockInvokeCapability = jest.fn();
const mockQuoteCapability = jest.fn();
const mockCatalog = jest.fn();
const mockBounties = jest.fn();
const mockPublishContractFingerprint = jest.fn();

jest.mock(
  "tereno-client",
  () => ({
    createTerenoClient: jest.fn(() => ({
      invokeCapability: mockInvokeCapability,
      quoteCapability: mockQuoteCapability,
      catalog: mockCatalog,
      bounties: mockBounties,
      publishContractFingerprint: mockPublishContractFingerprint,
    })),
  }),
  { virtual: true },
);

const MOCK_CONTRACT = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const MOCK_WALLET_ADDRESS = "0x1111111111111111111111111111111111111111";

/**
 * Creates a mocked EVM wallet provider configured for Base Mainnet.
 *
 * @returns A mocked EvmWalletProvider instance.
 */
function createMockWalletProvider(): EvmWalletProvider {
  return {
    getAddress: jest.fn().mockReturnValue(MOCK_WALLET_ADDRESS),
    getName: jest.fn().mockReturnValue("mock_evm_wallet"),
    getNetwork: jest.fn().mockReturnValue({
      protocolFamily: "evm",
      chainId: "8453",
      networkId: "base-mainnet",
    }),
    signTypedData: jest.fn().mockResolvedValue("0xdeadbeef"),
  } as unknown as EvmWalletProvider;
}

describe("TerenoActionProvider Schemas", () => {
  describe("TerenoCheckContractSchema", () => {
    it("should successfully parse a valid Base EVM address", () => {
      const validInput = { address: MOCK_CONTRACT };
      const result = TerenoCheckContractSchema.safeParse(validInput);
      expect(result.success).toBe(true);
      expect(result.data).toEqual(validInput);
    });

    it("should reject an invalid address format", () => {
      const invalidInput = { address: "0xinvalidaddress" };
      const result = TerenoCheckContractSchema.safeParse(invalidInput);
      expect(result.success).toBe(false);
    });
  });

  describe("TerenoGetTokenMetadataSchema", () => {
    it("should parse valid token address", () => {
      const validInput = { address: MOCK_CONTRACT };
      const result = TerenoGetTokenMetadataSchema.safeParse(validInput);
      expect(result.success).toBe(true);
    });
  });

  describe("TerenoCheckTokenLaunchSchema", () => {
    it("should parse valid token launch address", () => {
      const validInput = { address: MOCK_CONTRACT };
      const result = TerenoCheckTokenLaunchSchema.safeParse(validInput);
      expect(result.success).toBe(true);
    });
  });

  describe("TerenoCheckTokenHoldersSchema", () => {
    it("should parse valid token holders address", () => {
      const validInput = { address: MOCK_CONTRACT };
      const result = TerenoCheckTokenHoldersSchema.safeParse(validInput);
      expect(result.success).toBe(true);
    });
  });

  describe("TerenoGetPredictionEvidenceSchema", () => {
    it("should parse a valid prediction question", () => {
      const validInput = {
        question: "Will Ethereum Pectra upgrade activate before Q4 2026?",
        market: "cross-venue",
      };
      const result = TerenoGetPredictionEvidenceSchema.safeParse(validInput);
      expect(result.success).toBe(true);
    });

    it("should reject too short question", () => {
      const invalidInput = { question: "No?" };
      const result = TerenoGetPredictionEvidenceSchema.safeParse(invalidInput);
      expect(result.success).toBe(false);
    });
  });

  describe("TerenoGetEntityEvidenceSchema", () => {
    it("should parse valid ticker, domain, and aspects", () => {
      const validInput = {
        ticker: "NVDA",
        domain: "nvidia.com",
        aspects: ["identity", "sanctions_watchlists", "prediction_exposure"] as const,
        objective: "compliance" as const,
      };
      const result = TerenoGetEntityEvidenceSchema.safeParse(validInput);
      expect(result.success).toBe(true);
    });

    it("should reject empty input without any entity identifier", () => {
      const result = TerenoGetEntityEvidenceSchema.safeParse({
        aspects: ["identity"],
      });
      expect(result.success).toBe(false);
    });

    it("should reject an invalid LEI format", () => {
      const result = TerenoGetEntityEvidenceSchema.safeParse({
        lei: "INVALID_LEI",
      });
      expect(result.success).toBe(false);
    });

    it("should serialize cleanly to JSON Schema for tool bindings", () => {
      const jsonSchema = z.toJSONSchema(TerenoGetEntityEvidenceSchema);
      expect(jsonSchema).toBeDefined();
      expect(jsonSchema.type).toBe("object");
    });
  });

  describe("TerenoListBountiesSchema", () => {
    it("should apply default limit of 20", () => {
      const result = TerenoListBountiesSchema.safeParse({});
      expect(result.success).toBe(true);
      expect(result.data?.limit).toBe(20);
    });
  });
});

describe("TerenoActionProvider", () => {
  const provider = terenoActionProvider();
  const mockWallet = createMockWalletProvider();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("should be an instance of TerenoActionProvider", () => {
    expect(provider).toBeInstanceOf(TerenoActionProvider);
  });

  it("should support Base mainnet and Base Sepolia", () => {
    const baseMainnet: Network = {
      protocolFamily: "evm",
      chainId: "8453",
      networkId: "base-mainnet",
    };
    const baseSepolia: Network = {
      protocolFamily: "evm",
      chainId: "84532",
      networkId: "base-sepolia",
    };
    const ethereumMainnet: Network = {
      protocolFamily: "evm",
      chainId: "1",
      networkId: "ethereum",
    };

    expect(provider.supportsNetwork(baseMainnet)).toBe(true);
    expect(provider.supportsNetwork(baseSepolia)).toBe(true);
    expect(provider.supportsNetwork(ethereumMainnet)).toBe(false);
  });

  it("should invoke entity.evidence via getEntityEvidence", async () => {
    mockInvokeCapability.mockResolvedValueOnce({
      data: {
        verdict: "allow",
        canonicalEntityId: "ent:ticker:NVDA",
        sanctionsScreening: { status: "no_match_all_mandatory_checked" },
      },
      settlement: null,
    });

    const output = await provider.getEntityEvidence(mockWallet, {
      ticker: "NVDA",
      domain: "nvidia.com",
    });

    expect(mockInvokeCapability).toHaveBeenCalledWith({
      capabilityId: "entity.evidence",
      ticker: "NVDA",
      domain: "nvidia.com",
    });
    expect(JSON.parse(output).data.verdict).toBe("allow");
  });

  it("should invoke token.launch.guard via checkTokenLaunch", async () => {
    mockInvokeCapability.mockResolvedValueOnce({
      data: { verdict: "allow", address: MOCK_CONTRACT },
      settlement: null,
    });

    const output = await provider.checkTokenLaunch(mockWallet, {
      address: MOCK_CONTRACT,
    });

    expect(mockInvokeCapability).toHaveBeenCalledWith({
      capabilityId: "token.launch.guard",
      address: MOCK_CONTRACT,
    });
    expect(JSON.parse(output).data.verdict).toBe("allow");
  });

  it("should return JSON error payload when client throws", async () => {
    mockInvokeCapability.mockRejectedValueOnce(new Error("x402 budget exceeded"));

    const output = await provider.getEntityEvidence(mockWallet, {
      query: "NVIDIA",
    });

    expect(JSON.parse(output)).toEqual({ error: "x402 budget exceeded" });
  });
});
