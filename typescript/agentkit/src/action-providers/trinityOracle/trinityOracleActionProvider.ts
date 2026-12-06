import { z } from "zod";
import { encodeFunctionData, formatEther, Hex, keccak256, parseEventLogs, toHex } from "viem";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { EvmWalletProvider } from "../../wallet-providers";
import {
  GetTrinityOracleInfoSchema,
  RequestTrinityRandomnessSchema,
  TrinityRequestIdSchema,
} from "./schemas";
import {
  REQUEST_STATES,
  SUPPORTED_NETWORKS,
  TRINITY_DEADLINE_SECONDS,
  TRINITY_ETH_BUFFER_BPS,
  TRINITY_ORACLE_ABI,
  TRINITY_ORACLE_ADDRESS,
  TRINITY_SOURCE_TERMS_HASH,
} from "./constants";

/**
 * TrinityOracleActionProvider requests and reads verifiable randomness from the
 * Trinity Cosmic Oracle on Base and Arbitrum One.
 */
export class TrinityOracleActionProvider extends ActionProvider<EvmWalletProvider> {
  /**
   * Constructs a new TrinityOracleActionProvider.
   */
  constructor() {
    super("trinity_oracle", []);
  }

  /**
   * Reads the current price and whether new requests are accepted.
   *
   * @param walletProvider - The wallet provider used for reads.
   * @param _ - No input.
   * @returns The price and availability as a message.
   */
  @CreateAction({
    name: "get_trinity_oracle_info",
    description: `
This tool reads the Trinity Cosmic Oracle's current price and whether it is accepting new randomness requests on the current network.
It sends no transaction and costs nothing.
`,
    schema: GetTrinityOracleInfoSchema,
  })
  async getInfo(
    walletProvider: EvmWalletProvider,
    _: z.infer<typeof GetTrinityOracleInfoSchema>,
  ): Promise<string> {
    try {
      const [ethFee, usdMicros, accepting] = await Promise.all([
        walletProvider.readContract({
          address: TRINITY_ORACLE_ADDRESS,
          abi: TRINITY_ORACLE_ABI,
          functionName: "quoteEthFee",
        }),
        walletProvider.readContract({
          address: TRINITY_ORACLE_ADDRESS,
          abi: TRINITY_ORACLE_ABI,
          functionName: "usdFeeMicros",
        }),
        walletProvider.readContract({
          address: TRINITY_ORACLE_ADDRESS,
          abi: TRINITY_ORACLE_ABI,
          functionName: "acceptingRequests",
        }),
      ]);
      const usd = (Number(usdMicros) / 1_000_000).toFixed(2);
      return [
        `Trinity Cosmic Oracle on ${walletProvider.getNetwork().networkId}`,
        `Contract: ${TRINITY_ORACLE_ADDRESS}`,
        `Price per request: $${usd} (currently ${formatEther(ethFee as bigint)} ETH)`,
        `Accepting requests: ${accepting ? "yes" : "no"}`,
        "Results usually arrive 2-3 minutes after payment and are final after a 5-minute challenge window.",
      ].join("\n");
    } catch (error) {
      return `Error reading Trinity Cosmic Oracle info: ${error}`;
    }
  }

  /**
   * Pays for one randomness request in ETH.
   *
   * @param walletProvider - The wallet provider used to pay.
   * @param _ - No input.
   * @returns The requestId and transaction hash.
   */
  @CreateAction({
    name: "request_trinity_randomness",
    description: `
This tool pays the Trinity Cosmic Oracle for one verifiable random number, in ETH from the agent's wallet.
It SPENDS MONEY: about 2.50 USD in ETH plus network gas. Only call it when the user has asked for a paid random draw.

The result is locked to a future public drand round, so nobody can know or choose it in advance.
It usually arrives in 2-3 minutes and becomes final 5 minutes later. Use get_trinity_randomness_result with the returned requestId.
A 2% buffer is sent for ETH price movement; any overpayment stays as withdrawable credit on the contract.
If nothing is delivered within 17 minutes, the full fee can be refunded with claim_trinity_refund.
`,
    schema: RequestTrinityRandomnessSchema,
  })
  async requestRandomness(
    walletProvider: EvmWalletProvider,
    _: z.infer<typeof RequestTrinityRandomnessSchema>,
  ): Promise<string> {
    try {
      const accepting = await walletProvider.readContract({
        address: TRINITY_ORACLE_ADDRESS,
        abi: TRINITY_ORACLE_ABI,
        functionName: "acceptingRequests",
      });
      if (!accepting) {
        return "Error: Trinity Cosmic Oracle is not accepting new requests on this network right now. No payment was sent.";
      }

      const quote = (await walletProvider.readContract({
        address: TRINITY_ORACLE_ADDRESS,
        abi: TRINITY_ORACLE_ABI,
        functionName: "quoteEthFee",
      })) as bigint;
      const value = quote + (quote * TRINITY_ETH_BUFFER_BPS) / 10_000n;

      const balance = await walletProvider.getBalance();
      if (balance < value) {
        return `Error: Insufficient ETH balance. The request needs ${formatEther(value)} ETH plus gas, but only ${formatEther(balance)} ETH is available. No payment was sent.`;
      }

      const block = await walletProvider.getPublicClient().getBlock();
      const deadline = block.timestamp + TRINITY_DEADLINE_SECONDS;
      const nonce = keccak256(
        toHex(`${walletProvider.getAddress()}:${Date.now()}:${Math.random()}`),
      );

      const hash = await walletProvider.sendTransaction({
        to: TRINITY_ORACLE_ADDRESS,
        data: encodeFunctionData({
          abi: TRINITY_ORACLE_ABI,
          functionName: "request",
          args: [nonce, TRINITY_SOURCE_TERMS_HASH, deadline],
        }),
        value,
      });

      const receipt = await walletProvider.waitForTransactionReceipt(hash);
      const [requested] = parseEventLogs({
        abi: TRINITY_ORACLE_ABI,
        eventName: "Requested",
        logs: receipt?.logs ?? [],
      });
      if (!requested) {
        return `Error: Payment transaction ${hash} did not emit a Trinity request. Check it on a block explorer before retrying.`;
      }

      return [
        "Requested Trinity Cosmic Oracle randomness.",
        `requestId: ${requested.args.requestId}`,
        `Transaction hash: ${hash}`,
        `Paid: ${formatEther(value)} ETH`,
        "Check back in about 8 minutes with get_trinity_randomness_result.",
      ].join("\n");
    } catch (error) {
      return `Error requesting Trinity Cosmic Oracle randomness: ${error}`;
    }
  }

  /**
   * Reads the status and, once final, the random result of a request.
   *
   * @param walletProvider - The wallet provider used for reads.
   * @param args - The requestId.
   * @returns The request status and result.
   */
  @CreateAction({
    name: "get_trinity_randomness_result",
    description: `
This tool reads a Trinity Cosmic Oracle request by requestId. It sends no transaction.
It reports whether the result is pending, provisional (inside the 5-minute challenge window), final, or refundable.
Only treat the random value as usable when the status is final.
`,
    schema: TrinityRequestIdSchema,
  })
  async getResult(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof TrinityRequestIdSchema>,
  ): Promise<string> {
    try {
      const r = (await walletProvider.readContract({
        address: TRINITY_ORACLE_ADDRESS,
        abi: TRINITY_ORACLE_ABI,
        functionName: "requests",
        args: [args.requestId as Hex],
      })) as readonly [
        string,
        Hex,
        Hex,
        Hex,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        number,
        number,
      ];
      const [, , , resultHash, , , , deliveryDeadline, challengeUntil, , stateIndex] = r;
      const state = REQUEST_STATES[stateIndex] ?? "Unknown";
      const now = (await walletProvider.getPublicClient().getBlock()).timestamp;

      if (state === "Unknown") return `No Trinity request found for ${args.requestId}.`;
      if (state === "Refunded") {
        return `Request ${args.requestId} was refunded and has no result. Withdraw the fee with claim_trinity_refund.`;
      }
      if (state === "RefundWithdrawn") {
        return `Request ${args.requestId} was refunded to the payer and has no result.`;
      }
      if (state === "Escrowed") {
        return now > deliveryDeadline
          ? `Request ${args.requestId} was not delivered before its deadline. The full fee can be refunded with claim_trinity_refund.`
          : `Request ${args.requestId} is paid and waiting for delivery (usually 2-3 minutes after payment).`;
      }
      if (now <= challengeUntil) {
        return `Request ${args.requestId} is delivered but provisional until unix time ${challengeUntil}. Do not use the result yet.`;
      }
      return [
        `Request ${args.requestId} is final.`,
        `Random result (bytes32): ${resultHash}`,
        "To pick among N options, use uint256(result) % N.",
      ].join("\n");
    } catch (error) {
      return `Error reading Trinity Cosmic Oracle request: ${error}`;
    }
  }

  /**
   * Claims the fee refund for a request that was not delivered in time.
   *
   * @param walletProvider - The wallet provider that paid for the request.
   * @param args - The requestId.
   * @returns The transaction hash.
   */
  @CreateAction({
    name: "claim_trinity_refund",
    description: `
This tool claims the full fee back for a Trinity Cosmic Oracle request that was not delivered before its deadline.
It sends a transaction (network gas only) from the wallet that paid, and returns the fee to that wallet in the asset it paid with.
`,
    schema: TrinityRequestIdSchema,
  })
  async claimRefund(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof TrinityRequestIdSchema>,
  ): Promise<string> {
    try {
      const hash = await walletProvider.sendTransaction({
        to: TRINITY_ORACLE_ADDRESS,
        data: encodeFunctionData({
          abi: TRINITY_ORACLE_ABI,
          functionName: "claimRefund",
          args: [args.requestId as Hex],
        }),
      });
      await walletProvider.waitForTransactionReceipt(hash);
      return `Claimed refund for request ${args.requestId}. Transaction hash: ${hash}`;
    } catch (error) {
      return `Error claiming Trinity Cosmic Oracle refund: ${error}`;
    }
  }

  /**
   * Checks if the provider supports the given network.
   *
   * @param network - The network to check.
   * @returns True on Base mainnet and Arbitrum One.
   */
  supportsNetwork = (network: Network) =>
    network.protocolFamily === "evm" && SUPPORTED_NETWORKS.includes(network.networkId ?? "");
}

export const trinityOracleActionProvider = () => new TrinityOracleActionProvider();
