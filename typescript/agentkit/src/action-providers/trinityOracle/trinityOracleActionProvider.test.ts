import { encodeAbiParameters, encodeFunctionData, keccak256, parseEther, toHex } from "viem";
import { EvmWalletProvider } from "../../wallet-providers";
import { trinityOracleActionProvider } from "./trinityOracleActionProvider";
import { TrinityRequestIdSchema } from "./schemas";
import { TRINITY_ORACLE_ABI, TRINITY_ORACLE_ADDRESS, TRINITY_SOURCE_TERMS_HASH } from "./constants";

const MOCK_ADDRESS = "0x1234567890123456789012345678901234543210";
const REQUEST_ID = `0x${"ab".repeat(32)}` as const;
const RESULT = `0x${"cd".repeat(32)}` as const;
const ZERO32 = `0x${"00".repeat(32)}` as const;
const TX_HASH = `0x${"12".repeat(32)}` as const;
const NOW = 1_800_000_000n;
const QUOTE = parseEther("0.001");

/**
 * Builds a Requested event log as the live contract emits it.
 *
 * @returns A receipt log.
 */
function requestedLog() {
  return {
    address: TRINITY_ORACLE_ADDRESS,
    topics: [
      keccak256(toHex("Requested(bytes32,address,bytes32,bytes32,uint64,uint64,uint8,uint256)")),
      REQUEST_ID,
      encodeAbiParameters([{ type: "address" }], [MOCK_ADDRESS]),
      ZERO32,
    ],
    data: encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "uint64" },
        { type: "uint64" },
        { type: "uint8" },
        { type: "uint256" },
      ],
      [TRINITY_SOURCE_TERMS_HASH, NOW, NOW + 1020n, 0, QUOTE],
    ),
    blockHash: ZERO32,
    blockNumber: 1n,
    logIndex: 0,
    transactionHash: TX_HASH,
    transactionIndex: 0,
    removed: false,
  };
}

/**
 * Builds a requests(requestId) tuple.
 *
 * @param state - The request state index.
 * @param challengeUntil - End of the challenge window.
 * @param deliveryDeadline - Refund deadline.
 * @returns The tuple.
 */
function requestTuple(state: number, challengeUntil = 0n, deliveryDeadline = NOW + 1020n) {
  return [
    MOCK_ADDRESS,
    TRINITY_SOURCE_TERMS_HASH,
    ZERO32,
    RESULT,
    QUOTE,
    0n,
    NOW,
    deliveryDeadline,
    challengeUntil,
    0,
    state,
  ];
}

describe("TrinityOracleActionProvider", () => {
  const provider = trinityOracleActionProvider();
  let wallet: jest.Mocked<EvmWalletProvider>;
  let reads: Record<string, unknown>;

  beforeEach(() => {
    reads = { quoteEthFee: QUOTE, usdFeeMicros: 2_500_000n, acceptingRequests: true };
    wallet = {
      getAddress: jest.fn().mockReturnValue(MOCK_ADDRESS),
      getNetwork: jest.fn().mockReturnValue({ protocolFamily: "evm", networkId: "base-mainnet" }),
      getBalance: jest.fn().mockResolvedValue(parseEther("1")),
      readContract: jest
        .fn()
        .mockImplementation(({ functionName }) => Promise.resolve(reads[functionName])),
      getPublicClient: jest
        .fn()
        .mockReturnValue({ getBlock: jest.fn().mockResolvedValue({ timestamp: NOW }) }),
      sendTransaction: jest.fn().mockResolvedValue(TX_HASH),
      waitForTransactionReceipt: jest.fn().mockResolvedValue({ logs: [requestedLog()] }),
    } as unknown as jest.Mocked<EvmWalletProvider>;
  });

  describe("schemas", () => {
    it("accepts a 32-byte requestId", () => {
      expect(TrinityRequestIdSchema.safeParse({ requestId: REQUEST_ID }).success).toBe(true);
    });
    it("rejects a malformed requestId", () => {
      expect(TrinityRequestIdSchema.safeParse({ requestId: "0x1234" }).success).toBe(false);
    });
  });

  describe("supportsNetwork", () => {
    it("supports Base and Arbitrum One", () => {
      expect(provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-mainnet" })).toBe(
        true,
      );
      expect(
        provider.supportsNetwork({ protocolFamily: "evm", networkId: "arbitrum-mainnet" }),
      ).toBe(true);
    });
    it("does not support other networks", () => {
      expect(provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-sepolia" })).toBe(
        false,
      );
      expect(provider.supportsNetwork({ protocolFamily: "svm", networkId: "solana-mainnet" })).toBe(
        false,
      );
    });
  });

  describe("get_trinity_oracle_info", () => {
    it("reports price and availability", async () => {
      const out = await provider.getInfo(wallet, {});
      expect(out).toContain("$2.50");
      expect(out).toContain("0.001 ETH");
      expect(out).toContain("Accepting requests: yes");
    });
  });

  describe("request_trinity_randomness", () => {
    it("pays the quote plus a 2% buffer and returns the requestId", async () => {
      const out = await provider.requestRandomness(wallet, {});
      const call = wallet.sendTransaction.mock.calls[0][0];
      expect(call.to).toBe(TRINITY_ORACLE_ADDRESS);
      expect(call.value).toBe((QUOTE * 102n) / 100n);
      expect(call.data?.slice(0, 10)).toBe(
        encodeFunctionData({
          abi: TRINITY_ORACLE_ABI,
          functionName: "request",
          args: [ZERO32, TRINITY_SOURCE_TERMS_HASH, NOW + 1020n],
        }).slice(0, 10),
      );
      expect(call.data).toContain(TRINITY_SOURCE_TERMS_HASH.slice(2));
      expect(out).toContain(`requestId: ${REQUEST_ID}`);
    });

    it("does not pay when requests are paused", async () => {
      reads.acceptingRequests = false;
      const out = await provider.requestRandomness(wallet, {});
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
      expect(out).toContain("No payment was sent");
    });

    it("does not pay when the balance is too low", async () => {
      wallet.getBalance.mockResolvedValue(QUOTE);
      const out = await provider.requestRandomness(wallet, {});
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
      expect(out).toContain("Insufficient ETH balance");
    });

    it("reports a receipt without a Requested event", async () => {
      wallet.waitForTransactionReceipt.mockResolvedValue({ logs: [] });
      const out = await provider.requestRandomness(wallet, {});
      expect(out).toContain("did not emit a Trinity request");
    });
  });

  describe("get_trinity_randomness_result", () => {
    it("withholds a provisional result", async () => {
      reads.requests = requestTuple(2, NOW + 100n);
      const out = await provider.getResult(wallet, { requestId: REQUEST_ID });
      expect(out).toContain("provisional");
      expect(out).not.toContain(RESULT);
    });

    it("returns a final result after the challenge window", async () => {
      reads.requests = requestTuple(4, NOW - 1n);
      const out = await provider.getResult(wallet, { requestId: REQUEST_ID });
      expect(out).toContain("is final");
      expect(out).toContain(RESULT);
    });

    it("reports an overdue request as refundable", async () => {
      reads.requests = requestTuple(1, 0n, NOW - 1n);
      const out = await provider.getResult(wallet, { requestId: REQUEST_ID });
      expect(out).toContain("claim_trinity_refund");
    });

    it("reports a missing request", async () => {
      reads.requests = requestTuple(0);
      const out = await provider.getResult(wallet, { requestId: REQUEST_ID });
      expect(out).toContain("No Trinity request found");
    });
  });

  describe("claim_trinity_refund", () => {
    it("sends claimRefund for the requestId", async () => {
      const out = await provider.claimRefund(wallet, { requestId: REQUEST_ID });
      expect(wallet.sendTransaction).toHaveBeenCalledWith({
        to: TRINITY_ORACLE_ADDRESS,
        data: encodeFunctionData({
          abi: TRINITY_ORACLE_ABI,
          functionName: "claimRefund",
          args: [REQUEST_ID],
        }),
      });
      expect(out).toContain(TX_HASH);
    });
  });
});
