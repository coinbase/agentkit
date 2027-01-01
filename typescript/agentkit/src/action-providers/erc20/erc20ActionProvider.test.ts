import { erc20ActionProvider } from "./erc20ActionProvider";
import { TransferSchema, GetTokenAddressSchema, ApproveSchema, AllowanceSchema } from "./schemas";
import { EvmWalletProvider } from "../../wallet-providers";
import { ChainDoesNotSupportContract } from "viem";
import { foundry } from "viem/chains";

const MOCK_AMOUNT = 15;
const MOCK_DECIMALS = 6;
const MOCK_CONTRACT_ADDRESS = "0x1234567890123456789012345678901234567890";
const MOCK_DESTINATION = "0x9876543210987654321098765432109876543210";
const MOCK_ADDRESS = "0x1234567890123456789012345678901234567890";
const MOCK_SPENDER = "0xabcdef1234567890123456789012345678901234";

describe("Transfer Schema", () => {
  it("should successfully parse valid input", () => {
    const validInput = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      destinationAddress: MOCK_DESTINATION,
    };

    const result = TransferSchema.safeParse(validInput);

    expect(result.success).toBe(true);
    expect(result.data).toEqual(validInput);
  });

  it("should fail parsing empty input", () => {
    const emptyInput = {};
    const result = TransferSchema.safeParse(emptyInput);

    expect(result.success).toBe(false);
  });
});

describe("Get Balance Action", () => {
  let mockWallet: jest.Mocked<EvmWalletProvider>;
  let mockMulticall: jest.Mock;
  let mockReadContract: jest.Mock;
  const actionProvider = erc20ActionProvider();

  beforeEach(async () => {
    mockMulticall = jest.fn();
    mockReadContract = jest.fn();
    const mockPublicClient = {
      multicall: mockMulticall,
      readContract: mockReadContract,
      getCode: jest.fn().mockResolvedValue("0x"),
    };

    mockWallet = {
      getAddress: jest.fn().mockReturnValue(MOCK_ADDRESS),
      getPublicClient: jest.fn().mockReturnValue(mockPublicClient),
    } as unknown as jest.Mocked<EvmWalletProvider>;
  });

  it("should successfully respond", async () => {
    mockMulticall.mockResolvedValueOnce([
      { result: "MockToken" }, // name
      { result: MOCK_DECIMALS }, // decimals
      { result: BigInt(MOCK_AMOUNT * 10 ** MOCK_DECIMALS) }, // balance
    ]);

    const args = {
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      address: null,
    };

    const response = await actionProvider.getBalance(mockWallet, args);

    expect(mockMulticall).toHaveBeenCalled();
    expect(response).toContain(
      `Balance of MockToken (${MOCK_CONTRACT_ADDRESS}) at address ${MOCK_ADDRESS} is ${MOCK_AMOUNT}`,
    );
  });

  it("should fail with an error", async () => {
    const args = {
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      address: null,
    };

    mockMulticall.mockRejectedValue(new Error("Failed to get balance"));

    const response = await actionProvider.getBalance(mockWallet, args);

    expect(mockMulticall).toHaveBeenCalled();
    expect(mockReadContract).not.toHaveBeenCalled();

    expect(response).toContain("Error: Could not fetch token details");
  });

  it("should read the token with plain calls on a chain without multicall3", async () => {
    mockMulticall.mockRejectedValue(
      new ChainDoesNotSupportContract({ chain: foundry, contract: { name: "multicall3" } }),
    );
    mockReadContract.mockImplementation(async ({ functionName }) => {
      switch (functionName) {
        case "name":
          return "MockToken";
        case "decimals":
          return MOCK_DECIMALS;
        case "balanceOf":
          return BigInt(MOCK_AMOUNT * 10 ** MOCK_DECIMALS);
      }
    });

    const args = {
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      address: null,
    };

    const response = await actionProvider.getBalance(mockWallet, args);

    expect(mockReadContract).toHaveBeenCalledTimes(3);
    expect(mockReadContract).toHaveBeenCalledWith(
      expect.objectContaining({ functionName: "balanceOf", args: [MOCK_ADDRESS] }),
    );
    expect(response).toContain(
      `Balance of MockToken (${MOCK_CONTRACT_ADDRESS}) at address ${MOCK_ADDRESS} is ${MOCK_AMOUNT}`,
    );
  });

  it("should fail when a plain call fails on a chain without multicall3", async () => {
    mockMulticall.mockRejectedValue(
      new ChainDoesNotSupportContract({ chain: foundry, contract: { name: "multicall3" } }),
    );
    mockReadContract.mockRejectedValue(new Error("execution reverted"));

    const args = {
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      address: null,
    };

    const response = await actionProvider.getBalance(mockWallet, args);

    expect(response).toContain("Error: Could not fetch token details");
  });
});

describe("Transfer Action", () => {
  const TRANSACTION_HASH = "0xghijkl987654321";

  let mockWallet: jest.Mocked<EvmWalletProvider>;
  let mockMulticall: jest.Mock;

  const actionProvider = erc20ActionProvider();

  beforeEach(async () => {
    mockMulticall = jest.fn();
    const mockPublicClient = {
      multicall: mockMulticall,
      getCode: jest.fn().mockResolvedValue("0x"),
    };

    mockWallet = {
      sendTransaction: jest.fn(),
      waitForTransactionReceipt: jest.fn(),
      getName: jest.fn().mockReturnValue("evm_wallet_provider"),
      getNetwork: jest.fn().mockReturnValue({
        networkId: "base-mainnet",
      }),
      getPublicClient: jest.fn().mockReturnValue(mockPublicClient),
      getAddress: jest.fn().mockReturnValue(MOCK_ADDRESS),
    } as unknown as jest.Mocked<EvmWalletProvider>;

    mockWallet.sendTransaction.mockResolvedValue(TRANSACTION_HASH);
    mockWallet.waitForTransactionReceipt.mockResolvedValue({ status: "success" });
  });

  it("should successfully respond", async () => {
    mockMulticall.mockResolvedValueOnce([
      { result: "MockToken" }, // name
      { result: MOCK_DECIMALS }, // decimals
      { result: BigInt(100000 * 10 ** MOCK_DECIMALS) }, // balance
    ]);

    const args = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      destinationAddress: MOCK_DESTINATION,
    };

    const response = await actionProvider.transfer(mockWallet, args);

    expect(mockMulticall).toHaveBeenCalled();
    expect(mockWallet.sendTransaction).toHaveBeenCalled();
    expect(mockWallet.waitForTransactionReceipt).toHaveBeenCalledWith(TRANSACTION_HASH);
    expect(response).toContain(
      `Transferred ${MOCK_AMOUNT} of MockToken (${MOCK_CONTRACT_ADDRESS}) to ${MOCK_DESTINATION}`,
    );
    expect(response).toContain(`Transaction hash for the transfer: ${TRANSACTION_HASH}`);
  });

  it("should fail with an error", async () => {
    mockMulticall.mockRejectedValue(new Error("Failed to get token details"));

    const args = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      destinationAddress: MOCK_DESTINATION,
    };

    const response = await actionProvider.transfer(mockWallet, args);

    expect(mockMulticall).toHaveBeenCalled();
    expect(response).toContain("Error: Could not fetch token details");
  });

  it("reports a sent transfer as unconfirmed, with its hash, when only the receipt lookup fails", async () => {
    mockMulticall.mockResolvedValueOnce([
      { result: "MockToken" }, // name
      { result: MOCK_DECIMALS }, // decimals
      { result: BigInt(100000 * 10 ** MOCK_DECIMALS) }, // balance
    ]);
    mockWallet.waitForTransactionReceipt.mockRejectedValue(new Error("Internal JSON-RPC error"));

    const args = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      destinationAddress: MOCK_DESTINATION,
    };

    const response = await actionProvider.transfer(mockWallet, args);

    expect(mockWallet.sendTransaction).toHaveBeenCalledTimes(1);
    expect(response.startsWith("Error")).toBe(false);
    expect(response).toContain("was sent, but its receipt could not be confirmed yet");
    expect(response).toContain("Internal JSON-RPC error");
    expect(response).toContain(`Transaction hash for the transfer: ${TRANSACTION_HASH}`);
    expect(response).toContain("Do not send this transfer again");
  });

  it("reports a mined transfer that reverted as not transferred, with its hash", async () => {
    mockMulticall.mockResolvedValueOnce([
      { result: "MockToken" }, // name
      { result: MOCK_DECIMALS }, // decimals
      { result: BigInt(100000 * 10 ** MOCK_DECIMALS) }, // balance
    ]);
    mockWallet.waitForTransactionReceipt.mockResolvedValue({ status: "reverted" });

    const args = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      destinationAddress: MOCK_DESTINATION,
    };

    const response = await actionProvider.transfer(mockWallet, args);

    expect(response).not.toContain("Transferred");
    expect(response).toContain(
      "failed on chain (receipt status: reverted): no tokens were transferred",
    );
    expect(response).toContain(`Transaction hash for the transfer: ${TRANSACTION_HASH}`);
  });

  it("reports a smart-wallet user operation that failed as not transferred", async () => {
    mockMulticall.mockResolvedValueOnce([
      { result: "MockToken" }, // name
      { result: MOCK_DECIMALS }, // decimals
      { result: BigInt(100000 * 10 ** MOCK_DECIMALS) }, // balance
    ]);
    mockWallet.waitForTransactionReceipt.mockResolvedValue({ status: "failed" });

    const args = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      destinationAddress: MOCK_DESTINATION,
    };

    const response = await actionProvider.transfer(mockWallet, args);

    expect(response).not.toContain("Transferred");
    expect(response).toContain(
      "failed on chain (receipt status: failed): no tokens were transferred",
    );
    expect(response).toContain(`Transaction hash for the transfer: ${TRANSACTION_HASH}`);
  });

  it("reports a completed smart-wallet user operation as transferred", async () => {
    mockMulticall.mockResolvedValueOnce([
      { result: "MockToken" }, // name
      { result: MOCK_DECIMALS }, // decimals
      { result: BigInt(100000 * 10 ** MOCK_DECIMALS) }, // balance
    ]);
    mockWallet.waitForTransactionReceipt.mockResolvedValue({ status: "complete" });

    const args = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      destinationAddress: MOCK_DESTINATION,
    };

    const response = await actionProvider.transfer(mockWallet, args);

    expect(response).toContain(
      `Transferred ${MOCK_AMOUNT} of MockToken (${MOCK_CONTRACT_ADDRESS}) to ${MOCK_DESTINATION}`,
    );
  });

  it("does not report a transfer when the receipt status does not say it succeeded", async () => {
    mockMulticall.mockResolvedValueOnce([
      { result: "MockToken" }, // name
      { result: MOCK_DECIMALS }, // decimals
      { result: BigInt(100000 * 10 ** MOCK_DECIMALS) }, // balance
    ]);
    mockWallet.waitForTransactionReceipt.mockResolvedValue({});

    const args = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      destinationAddress: MOCK_DESTINATION,
    };

    const response = await actionProvider.transfer(mockWallet, args);

    expect(response).not.toContain("Transferred");
    expect(response.startsWith("Error")).toBe(false);
    expect(response).toContain("was sent, but its receipt does not confirm success");
    expect(response).toContain(`Transaction hash for the transfer: ${TRANSACTION_HASH}`);
    expect(response).toContain("Do not send this transfer again");
  });

  it("still reports a failure when the transfer transaction is not sent", async () => {
    mockMulticall.mockResolvedValueOnce([
      { result: "MockToken" }, // name
      { result: MOCK_DECIMALS }, // decimals
      { result: BigInt(100000 * 10 ** MOCK_DECIMALS) }, // balance
    ]);
    mockWallet.sendTransaction.mockRejectedValue(new Error("Transaction failed"));

    const args = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      destinationAddress: MOCK_DESTINATION,
    };

    const response = await actionProvider.transfer(mockWallet, args);

    expect(mockWallet.waitForTransactionReceipt).not.toHaveBeenCalled();
    expect(response).toContain("Error transferring the asset: Error: Transaction failed");
  });

  describe("supportsNetwork", () => {
    it("should return true when protocolFamily is evm", () => {
      expect(actionProvider.supportsNetwork({ protocolFamily: "evm" })).toBe(true);
    });

    it("should return false when protocolFamily is not evm", () => {
      expect(actionProvider.supportsNetwork({ protocolFamily: "solana" })).toBe(false);
    });
  });
});

describe("GetTokenAddress Schema", () => {
  it("should successfully parse valid token symbol", () => {
    const validInput = { symbol: "usdc" };
    const result = GetTokenAddressSchema.safeParse(validInput);

    expect(result.success).toBe(true);
    expect(result.data?.symbol).toBe("USDC"); // Should be uppercase
  });

  it("should fail parsing empty symbol", () => {
    const emptyInput = { symbol: "" };
    const result = GetTokenAddressSchema.safeParse(emptyInput);

    expect(result.success).toBe(false);
  });

  it("should fail parsing symbol too long", () => {
    const longInput = { symbol: "VERYLONGTOKENSYMBOL" };
    const result = GetTokenAddressSchema.safeParse(longInput);

    expect(result.success).toBe(false);
  });
});

describe("Approve Schema", () => {
  it("should successfully parse valid input", () => {
    const validInput = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      spenderAddress: MOCK_SPENDER,
    };

    const result = ApproveSchema.safeParse(validInput);

    expect(result.success).toBe(true);
    expect(result.data).toEqual(validInput);
  });

  it("should fail parsing empty input", () => {
    const emptyInput = {};
    const result = ApproveSchema.safeParse(emptyInput);

    expect(result.success).toBe(false);
  });

  it("should fail parsing invalid token address", () => {
    const invalidInput = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: "invalid-address",
      spenderAddress: MOCK_SPENDER,
    };
    const result = ApproveSchema.safeParse(invalidInput);

    expect(result.success).toBe(false);
  });

  it("should fail parsing invalid spender address", () => {
    const invalidInput = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      spenderAddress: "invalid-address",
    };
    const result = ApproveSchema.safeParse(invalidInput);

    expect(result.success).toBe(false);
  });
});

describe("Allowance Schema", () => {
  it("should successfully parse valid input", () => {
    const validInput = {
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      spenderAddress: MOCK_SPENDER,
    };

    const result = AllowanceSchema.safeParse(validInput);

    expect(result.success).toBe(true);
    expect(result.data).toEqual(validInput);
  });

  it("should fail parsing empty input", () => {
    const emptyInput = {};
    const result = AllowanceSchema.safeParse(emptyInput);

    expect(result.success).toBe(false);
  });

  it("should fail parsing invalid token address", () => {
    const invalidInput = {
      tokenAddress: "invalid-address",
      spenderAddress: MOCK_SPENDER,
    };
    const result = AllowanceSchema.safeParse(invalidInput);

    expect(result.success).toBe(false);
  });

  it("should fail parsing invalid spender address", () => {
    const invalidInput = {
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      spenderAddress: "invalid-address",
    };
    const result = AllowanceSchema.safeParse(invalidInput);

    expect(result.success).toBe(false);
  });
});

describe("Approve Action", () => {
  const TRANSACTION_HASH = "0xapprove123456789";

  let mockWallet: jest.Mocked<EvmWalletProvider>;
  let mockMulticall: jest.Mock;

  const actionProvider = erc20ActionProvider();

  beforeEach(async () => {
    mockMulticall = jest.fn();
    const mockPublicClient = {
      multicall: mockMulticall,
      getCode: jest.fn().mockResolvedValue("0x"),
    };

    mockWallet = {
      sendTransaction: jest.fn(),
      waitForTransactionReceipt: jest.fn(),
      getName: jest.fn().mockReturnValue("evm_wallet_provider"),
      getNetwork: jest.fn().mockReturnValue({
        networkId: "base-mainnet",
      }),
      getPublicClient: jest.fn().mockReturnValue(mockPublicClient),
      getAddress: jest.fn().mockReturnValue(MOCK_ADDRESS),
    } as unknown as jest.Mocked<EvmWalletProvider>;

    mockWallet.sendTransaction.mockResolvedValue(TRANSACTION_HASH);
    mockWallet.waitForTransactionReceipt.mockResolvedValue({ status: "success" });
  });

  it("should successfully approve tokens", async () => {
    mockMulticall.mockResolvedValueOnce([
      { result: "MockToken" }, // name
      { result: MOCK_DECIMALS }, // decimals
      { result: BigInt(100000 * 10 ** MOCK_DECIMALS) }, // balance
    ]);

    const args = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      spenderAddress: MOCK_SPENDER,
    };

    const response = await actionProvider.approve(mockWallet, args);

    expect(mockMulticall).toHaveBeenCalled();
    expect(mockWallet.sendTransaction).toHaveBeenCalled();
    expect(mockWallet.waitForTransactionReceipt).toHaveBeenCalledWith(TRANSACTION_HASH);
    expect(response).toContain(
      `Approved ${MOCK_AMOUNT} MockToken (${MOCK_CONTRACT_ADDRESS}) for spender ${MOCK_SPENDER}`,
    );
    expect(response).toContain(`Transaction hash: ${TRANSACTION_HASH}`);
  });

  it("should fail with an error when token details cannot be fetched", async () => {
    mockMulticall.mockRejectedValue(new Error("Failed to get token details"));

    const args = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      spenderAddress: MOCK_SPENDER,
    };

    const response = await actionProvider.approve(mockWallet, args);

    expect(mockMulticall).toHaveBeenCalled();
    expect(response).toContain("Error: Could not fetch token details");
  });

  it("should fail with an error when transaction fails", async () => {
    mockMulticall.mockResolvedValueOnce([
      { result: "MockToken" }, // name
      { result: MOCK_DECIMALS }, // decimals
      { result: BigInt(100000 * 10 ** MOCK_DECIMALS) }, // balance
    ]);

    mockWallet.sendTransaction.mockRejectedValue(new Error("Transaction failed"));

    const args = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      spenderAddress: MOCK_SPENDER,
    };

    const response = await actionProvider.approve(mockWallet, args);

    expect(response).toContain("Error approving tokens: Error: Transaction failed");
  });

  it("reports a mined approval that reverted as not approved, with its hash", async () => {
    mockMulticall.mockResolvedValueOnce([
      { result: "MockToken" }, // name
      { result: MOCK_DECIMALS }, // decimals
      { result: BigInt(100000 * 10 ** MOCK_DECIMALS) }, // balance
    ]);
    mockWallet.waitForTransactionReceipt.mockResolvedValue({ status: "reverted" });

    const args = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      spenderAddress: MOCK_SPENDER,
    };

    const response = await actionProvider.approve(mockWallet, args);

    expect(response).not.toContain("Approved");
    expect(response).toContain(
      "failed on chain (receipt status: reverted): the allowance was not changed",
    );
    expect(response).toContain(`Transaction hash: ${TRANSACTION_HASH}`);
  });

  it("reports a smart-wallet user operation that failed as not approved", async () => {
    mockMulticall.mockResolvedValueOnce([
      { result: "MockToken" }, // name
      { result: MOCK_DECIMALS }, // decimals
      { result: BigInt(100000 * 10 ** MOCK_DECIMALS) }, // balance
    ]);
    mockWallet.waitForTransactionReceipt.mockResolvedValue({ status: "failed" });

    const args = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      spenderAddress: MOCK_SPENDER,
    };

    const response = await actionProvider.approve(mockWallet, args);

    expect(response).not.toContain("Approved");
    expect(response).toContain(
      "failed on chain (receipt status: failed): the allowance was not changed",
    );
  });

  it("does not report an approval when the receipt status does not say it succeeded", async () => {
    mockMulticall.mockResolvedValueOnce([
      { result: "MockToken" }, // name
      { result: MOCK_DECIMALS }, // decimals
      { result: BigInt(100000 * 10 ** MOCK_DECIMALS) }, // balance
    ]);
    mockWallet.waitForTransactionReceipt.mockResolvedValue({});

    const args = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      spenderAddress: MOCK_SPENDER,
    };

    const response = await actionProvider.approve(mockWallet, args);

    expect(response).not.toContain("Approved");
    expect(response).toContain("was sent, but its receipt does not confirm success");
    expect(response).toContain("Do not send this approval again");
  });

  it("reports a sent approval as unconfirmed, with its hash, when only the receipt lookup fails", async () => {
    mockMulticall.mockResolvedValueOnce([
      { result: "MockToken" }, // name
      { result: MOCK_DECIMALS }, // decimals
      { result: BigInt(100000 * 10 ** MOCK_DECIMALS) }, // balance
    ]);
    mockWallet.waitForTransactionReceipt.mockRejectedValue(new Error("Internal JSON-RPC error"));

    const args = {
      amount: MOCK_AMOUNT.toString(),
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      spenderAddress: MOCK_SPENDER,
    };

    const response = await actionProvider.approve(mockWallet, args);

    expect(mockWallet.sendTransaction).toHaveBeenCalledTimes(1);
    expect(response.startsWith("Error")).toBe(false);
    expect(response).toContain("was sent, but its receipt could not be confirmed yet");
    expect(response).toContain(`Transaction hash: ${TRANSACTION_HASH}`);
    expect(response).toContain("Do not send this approval again");
  });
});

describe("Get Allowance Action", () => {
  let mockWallet: jest.Mocked<EvmWalletProvider>;
  let mockMulticall: jest.Mock;
  let mockReadContract: jest.Mock;

  const actionProvider = erc20ActionProvider();

  beforeEach(async () => {
    mockMulticall = jest.fn();
    mockReadContract = jest.fn();
    const mockPublicClient = {
      multicall: mockMulticall,
      getCode: jest.fn().mockResolvedValue("0x"),
    };

    mockWallet = {
      readContract: mockReadContract,
      getName: jest.fn().mockReturnValue("evm_wallet_provider"),
      getNetwork: jest.fn().mockReturnValue({
        networkId: "base-mainnet",
      }),
      getPublicClient: jest.fn().mockReturnValue(mockPublicClient),
      getAddress: jest.fn().mockReturnValue(MOCK_ADDRESS),
    } as unknown as jest.Mocked<EvmWalletProvider>;
  });

  it("should successfully get allowance", async () => {
    const allowanceAmount = BigInt(MOCK_AMOUNT * 10 ** MOCK_DECIMALS);

    mockMulticall.mockResolvedValueOnce([
      { result: "MockToken" }, // name
      { result: MOCK_DECIMALS }, // decimals
      { result: BigInt(100000 * 10 ** MOCK_DECIMALS) }, // balance
    ]);

    mockReadContract.mockResolvedValue(allowanceAmount);

    const args = {
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      spenderAddress: MOCK_SPENDER,
    };

    const response = await actionProvider.getAllowance(mockWallet, args);

    expect(mockMulticall).toHaveBeenCalled();
    expect(mockReadContract).toHaveBeenCalled();
    expect(response).toContain(
      `Allowance for ${MOCK_SPENDER} to spend MockToken (${MOCK_CONTRACT_ADDRESS}) is ${MOCK_AMOUNT}`,
    );
  });

  it("should fail with an error when token details cannot be fetched", async () => {
    mockMulticall.mockRejectedValue(new Error("Failed to get token details"));

    const args = {
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      spenderAddress: MOCK_SPENDER,
    };

    const response = await actionProvider.getAllowance(mockWallet, args);

    expect(mockMulticall).toHaveBeenCalled();
    expect(response).toContain("Error: Could not fetch token details");
  });

  it("should fail with an error when allowance read fails", async () => {
    mockMulticall.mockResolvedValueOnce([
      { result: "MockToken" }, // name
      { result: MOCK_DECIMALS }, // decimals
      { result: BigInt(100000 * 10 ** MOCK_DECIMALS) }, // balance
    ]);

    mockReadContract.mockRejectedValue(new Error("Allowance read failed"));

    const args = {
      tokenAddress: MOCK_CONTRACT_ADDRESS,
      spenderAddress: MOCK_SPENDER,
    };

    const response = await actionProvider.getAllowance(mockWallet, args);

    expect(response).toContain("Error checking allowance: Error: Allowance read failed");
  });
});

describe("Get Token Address Action", () => {
  let mockWallet: jest.Mocked<EvmWalletProvider>;
  const actionProvider = erc20ActionProvider();

  beforeEach(() => {
    mockWallet = {
      getNetwork: jest.fn(),
    } as unknown as jest.Mocked<EvmWalletProvider>;
  });

  it("should return token address for valid symbol on base-mainnet", async () => {
    mockWallet.getNetwork.mockReturnValue({
      protocolFamily: "evm",
      networkId: "base-mainnet",
    });

    const response = await actionProvider.getTokenAddress(mockWallet, { symbol: "USDC" });
    expect(response).toContain(
      "Token address for USDC on base-mainnet: 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    );
  });

  it("should return token address for valid symbol on base-sepolia", async () => {
    mockWallet.getNetwork.mockReturnValue({
      protocolFamily: "evm",
      networkId: "base-sepolia",
    });

    const response = await actionProvider.getTokenAddress(mockWallet, { symbol: "EURC" });
    expect(response).toContain(
      "Token address for EURC on base-sepolia: 0x808456652fdb597867f38412077A9182bf77359F",
    );
  });

  it("should return error for unsupported network", async () => {
    mockWallet.getNetwork.mockReturnValue({
      protocolFamily: "evm",
      networkId: "unsupported-network",
    });

    const response = await actionProvider.getTokenAddress(mockWallet, { symbol: "USDC" });
    expect(response).toContain('Error: Token symbol "USDC" not found on unsupported-network');
  });

  it("should return error for unknown token symbol", async () => {
    mockWallet.getNetwork.mockReturnValue({
      protocolFamily: "evm",
      networkId: "base-mainnet",
    });

    const response = await actionProvider.getTokenAddress(mockWallet, { symbol: "UNKNOWN" });
    expect(response).toContain('Error: Token symbol "UNKNOWN" not found on base-mainnet');
    expect(response).toContain('Error: Token symbol "UNKNOWN" not found on base-mainnet');
  });

  it("should return error when network ID is not available", async () => {
    mockWallet.getNetwork.mockReturnValue({
      protocolFamily: "evm",
      // networkId is undefined
    });

    const response = await actionProvider.getTokenAddress(mockWallet, { symbol: "USDC" });
    expect(response).toContain('Error: Token symbol "USDC" not found on undefined');
  });
});
