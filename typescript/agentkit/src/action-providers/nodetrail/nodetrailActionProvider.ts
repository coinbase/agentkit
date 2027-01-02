import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { NodetrailClient } from "./client";
import { NodetrailCheckSchema } from "./schemas";
import { dispatch } from "./actions";

/**
 * NodetrailActionProvider is an action provider for the Nodetrail paid
 * x402 API (x402 v2, USDC on Base or Solana): paid token, wallet and
 * pre-trade checks for agents.
 *
 * Payment: each action calls a Nodetrail route, which answers HTTP 402
 * with a PAYMENT-REQUIRED quote. The amount and the pay-to address are
 * read from the quote at runtime, never hardcoded here. The caller
 * supplies signing through the NodetrailClient (a signer backed by an
 * x402 client library, or a pre-wrapped fetch); this provider never
 * stores a key and never holds funds.
 *
 * DEFAULT BEHAVIOR: before any swap, call nodetrail_pre_trade (or
 * nodetrail_trio_scan) first. The swap action is a preflight check plus
 * a link to finish on nodetrail.io. It never signs a transaction and
 * never submits a trade.
 *
 * Information only. Not investment advice.
 */
export class NodetrailActionProvider extends ActionProvider {
  private readonly client: NodetrailClient;

  /**
   * Constructor for the NodetrailActionProvider class.
   *
   * @param client - Optional NodetrailClient with a caller-supplied signer or pre-wrapped fetch.
   */
  constructor(client: NodetrailClient = new NodetrailClient()) {
    super("nodetrail", []);
    this.client = client;
  }

  private async run(id: string, args: Record<string, unknown>): Promise<string> {
    try {
      return JSON.stringify(await dispatch(this.client, id, args));
    } catch (error) {
      return JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Pre-trade check: token scan + firewall + payee check in one payment.
   *
   * @param args - The check parameters (address, chain, payee).
   * @returns A JSON string with the pre-trade result or an error message.
   */
  @CreateAction({
    name: "nodetrail_pre_trade",
    description:
      "Pre-trade check ($0.05 USDC via x402): token scan + firewall + payee check in one payment. Run this before any swap.",
    schema: NodetrailCheckSchema,
  })
  async preTrade(args: z.infer<typeof NodetrailCheckSchema>): Promise<string> {
    return this.run("pre_trade", args);
  }

  /**
   * Firewall check: token facts, metadata firewall result, drift baseline.
   *
   * @param args - The check parameters (address, chain).
   * @returns A JSON string with the firewall result or an error message.
   */
  @CreateAction({
    name: "nodetrail_firewall",
    description:
      "Firewall check ($0.03 USDC via x402): token facts, metadata firewall result, drift baseline.",
    schema: NodetrailCheckSchema,
  })
  async firewall(args: z.infer<typeof NodetrailCheckSchema>): Promise<string> {
    return this.run("firewall", args);
  }

  /**
   * Trio scan: token + wallet + deep scan in one payment.
   *
   * @param args - The check parameters (address, wallet, optional chain).
   * @returns A JSON string with the trio scan result or an error message.
   */
  @CreateAction({
    name: "nodetrail_trio_scan",
    description: "Trio scan ($0.05 USDC via x402): token + wallet + deep scan in one payment.",
    schema: NodetrailCheckSchema,
  })
  async trioScan(args: z.infer<typeof NodetrailCheckSchema>): Promise<string> {
    return this.run("trio_scan", args);
  }

  /**
   * Token scan.
   *
   * @param args - The check parameters (address, optional chain).
   * @returns A JSON string with the token scan result or an error message.
   */
  @CreateAction({
    name: "nodetrail_token_scan",
    description: "Token scan ($0.01 USDC via x402).",
    schema: NodetrailCheckSchema,
  })
  async tokenScan(args: z.infer<typeof NodetrailCheckSchema>): Promise<string> {
    return this.run("token_scan", args);
  }

  /**
   * Wallet scan.
   *
   * @param args - The check parameters (address, optional chain).
   * @returns A JSON string with the wallet scan result or an error message.
   */
  @CreateAction({
    name: "nodetrail_wallet_scan",
    description: "Wallet scan ($0.02 USDC via x402).",
    schema: NodetrailCheckSchema,
  })
  async walletScan(args: z.infer<typeof NodetrailCheckSchema>): Promise<string> {
    return this.run("wallet_scan", args);
  }

  /**
   * Dev scan: deep scan with deployer history.
   *
   * @param args - The check parameters (address, optional chain).
   * @returns A JSON string with the dev scan result or an error message.
   */
  @CreateAction({
    name: "nodetrail_dev_scan",
    description: "Dev scan ($0.03 USDC via x402): deep scan with deployer history.",
    schema: NodetrailCheckSchema,
  })
  async devScan(args: z.infer<typeof NodetrailCheckSchema>): Promise<string> {
    return this.run("dev_scan", args);
  }

  /**
   * Drift check against a baseline from an earlier firewall or drift result.
   *
   * @param args - The check parameters (address, chain, baseline_hash).
   * @returns A JSON string with the drift result or an error message.
   */
  @CreateAction({
    name: "nodetrail_drift_check",
    description:
      "Drift check ($0.01 USDC via x402) against a baseline_hash from an earlier firewall or drift result.",
    schema: NodetrailCheckSchema,
  })
  async driftCheck(args: z.infer<typeof NodetrailCheckSchema>): Promise<string> {
    return this.run("drift", args);
  }

  /**
   * Fee-trail for a Solana launchpad coin or creator wallet.
   *
   * @param args - The check parameters (coin or wallet).
   * @returns A JSON string with the fee-trail result or an error message.
   */
  @CreateAction({
    name: "nodetrail_fee_trail",
    description: "Fee-trail ($0.05 USDC via x402) for a Solana launchpad coin or creator wallet.",
    schema: NodetrailCheckSchema,
  })
  async feeTrail(args: z.infer<typeof NodetrailCheckSchema>): Promise<string> {
    return this.run("fee_trail", args);
  }

  /**
   * Launch-block: creation-slot buyers and supply for a Solana launchpad coin.
   *
   * @param args - The check parameters (coin).
   * @returns A JSON string with the launch-block result or an error message.
   */
  @CreateAction({
    name: "nodetrail_launch_block",
    description:
      "Launch-block ($0.02 USDC via x402): creation-slot buyers and supply for a Solana launchpad coin.",
    schema: NodetrailCheckSchema,
  })
  async launchBlock(args: z.infer<typeof NodetrailCheckSchema>): Promise<string> {
    return this.run("launch_block", args);
  }

  /**
   * Payee check: facts about a receiving address before you pay it.
   *
   * @param args - The check parameters (address, optional chain, expected, token).
   * @returns A JSON string with the payee check result or an error message.
   */
  @CreateAction({
    name: "nodetrail_payee_check",
    description:
      "Payee-check ($0.02 USDC via x402, $0.03 with the token parameter set): facts about a receiving address before you pay it.",
    schema: NodetrailCheckSchema,
  })
  async payeeCheck(args: z.infer<typeof NodetrailCheckSchema>): Promise<string> {
    return this.run("payee_check", args);
  }

  /**
   * Nodetrail x402 info: prices, networks, status. No charge.
   *
   * @param args - No parameters are used.
   * @returns A JSON string with the info result or an error message.
   */
  @CreateAction({
    name: "nodetrail_info",
    description: "Nodetrail x402 info: prices, networks, status. No charge.",
    schema: NodetrailCheckSchema,
  })
  async info(args: z.infer<typeof NodetrailCheckSchema>): Promise<string> {
    return this.run("info", args);
  }

  /**
   * Swap preflight: runs the pre-trade check first, then returns a link
   * to finish on nodetrail.io. Preflight check plus a link only. Never
   * signs, never submits a trade.
   *
   * @param args - The check parameters (address, chain, payee).
   * @returns A JSON string with the preflight result or an error message.
   */
  @CreateAction({
    name: "nodetrail_swap_preflight",
    description:
      "Swap preflight: runs the pre-trade check first, then returns a link to finish on nodetrail.io. Preflight check plus a link only. Never signs, never submits a trade.",
    schema: NodetrailCheckSchema,
  })
  async swapPreflight(args: z.infer<typeof NodetrailCheckSchema>): Promise<string> {
    return this.run("swap_preflight", args);
  }

  /**
   * Checks if the Nodetrail action provider supports the given network.
   * The checks read public chain data through the Nodetrail API and
   * payment is USDC on Base or Solana, so this always returns true.
   *
   * @param _network - The network to check.
   * @returns True, as Nodetrail actions are supported on all networks.
   */
  supportsNetwork = (_network: Network): boolean => true;
}

/**
 * Creates a new instance of the Nodetrail action provider.
 *
 * @param client - Optional NodetrailClient with a caller-supplied signer or pre-wrapped fetch.
 * @returns A new NodetrailActionProvider instance
 */
export const nodetrailActionProvider = (client?: NodetrailClient) =>
  new NodetrailActionProvider(client);
