// Timotheia action provider for Coinbase AgentKit: agent-to-agent settlement with conditions (arbiter, veto window, milestones, quorum). Non-custodial: the funds sit in a Timotheia contract, never with Timotheia.
// Your AgentKit wallet signs and sends. The Timotheia SDK (@timotheia/sdk) checks every transaction the API returns before it is sent. Protocol fee 0%, network gas only.
import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { EvmWalletProvider } from "../../wallet-providers";
import { Network } from "../../network";
import { CHAIN_IDS, DEFAULT_POLICY, Guard, STABLE, chainOf, walletShim, type Policy } from "./core";
import {
  CheckAgentSchema,
  ConfirmSchema,
  PreviewDealSchema,
  SettleSchema,
  StatusSchema,
} from "./schemas";

const API = "https://api.timotheia.com/api/v1";
const getJson = async (url: string) => {
  const r = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30000) });
  return r.json().catch(() => ({ error: `HTTP ${r.status}` }));
};

export type TimotheiaConfig = Partial<Policy>;

/** The calls of the Timotheia SDK (@timotheia/sdk) that this provider uses. */
interface TimotheiaClient {
  deal(block: string, params: Record<string, unknown>): Promise<string | string[]>;
  attest(agreementId: string): Promise<unknown>;
  object(agreementId: string): Promise<unknown>;
  release(agreementId: string): Promise<unknown>;
  refund(agreementId: string): Promise<unknown>;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Timotheia action provider: agent-to-agent settlement with conditions (arbiter, veto window, milestones, quorum).
 * Funds sit in a non-custodial Timotheia contract; the AgentKit wallet signs and sends.
 */
export class TimotheiaActionProvider extends ActionProvider<EvmWalletProvider> {
  private guard: Guard;

  /**
   * Creates the provider.
   *
   * @param config - Limits and preview rule: { requirePreview = true, perDealMaxUsd = 100, perDayMaxUsd = 500 } (null turns a limit off).
   */
  constructor(config: TimotheiaConfig = {}) {
    super("timotheia", []);
    this.guard = new Guard({ ...DEFAULT_POLICY, ...config });
  }

  /**
   * Shows the exact terms of a deal in plain words and returns the token that settle needs. Nothing is sent.
   *
   * @param wp - The AgentKit wallet provider.
   * @param args - The deal parameters.
   * @returns The preview as stringified JSON, or an error message.
   */
  @CreateAction({
    name: "preview_deal",
    description:
      "ALWAYS call this before timotheia settle. Returns the exact terms of a deal in plain words (what is locked, for whom, arbiter, expiry, fee) and a token. Nothing is sent. Show the summary to the user and wait for their yes before calling settle with the token.",
    schema: PreviewDealSchema,
  })
  async previewDeal(
    wp: EvmWalletProvider,
    args: z.infer<typeof PreviewDealSchema>,
  ): Promise<string> {
    try {
      return JSON.stringify(this.guard.preview(chainOf(wp.getNetwork()), args));
    } catch (e) {
      return `Error: ${message(e)}`;
    }
  }

  /**
   * Locks the chain's stablecoin in a non-custodial Timotheia agreement.
   *
   * @param wp - The AgentKit wallet provider.
   * @param args - The deal parameters and the token from preview_deal.
   * @returns The agreement id and where to follow it, or an error message.
   */
  @CreateAction({
    name: "settle",
    description:
      "Pay another agent you do not fully trust, with the payment depending on conditions. Locks the chain's stablecoin in a non-custodial Timotheia agreement and returns the agreement id. Needs the token from preview_deal for exactly these parameters, and only after the user agreed to the previewed terms.",
    schema: SettleSchema,
  })
  async settle(wp: EvmWalletProvider, args: z.infer<typeof SettleSchema>): Promise<string> {
    try {
      const chain = chainOf(wp.getNetwork());
      const { token, ...deal } = args;
      const n = this.guard.authorize(chain, deal, token);
      const t = await this.client(wp, chain);
      const id = await t.deal(n.block, {
        payee: n.payee,
        amount: n.amount,
        asset: STABLE[chain].toLowerCase(),
        terms: n.terms || undefined,
        arbiter: n.arbiter,
        expiryHours: n.expiryHours,
        windowHours: n.windowHours,
        milestones: n.milestones,
      });
      const first = Array.isArray(id) ? id[0] : id;
      return `Locked ${n.amount} ${STABLE[chain]} on ${chain} for ${n.payee} in Timotheia agreement ${first}. Status: ${API}/agreements/${first}?chain=${chain}. The arbiter or payer runs confirm; the payee is paid when every condition is true.`;
    } catch (e) {
      return `Error: ${message(e)}`;
    }
  }

  /**
   * Acts on an existing agreement with this wallet.
   *
   * @param wp - The AgentKit wallet provider.
   * @param args - The agreement id and the action (confirm, object, release or refund).
   * @returns The result as text, or an error message.
   */
  @CreateAction({
    name: "confirm",
    description:
      "Act on a Timotheia agreement with this wallet: confirm (as arbiter or voter), object (veto window), release or refund.",
    schema: ConfirmSchema,
  })
  async confirm(wp: EvmWalletProvider, args: z.infer<typeof ConfirmSchema>): Promise<string> {
    try {
      const t = await this.client(wp, chainOf(wp.getNetwork()));
      const out =
        args.action === "confirm"
          ? await t.attest(args.agreementId)
          : args.action === "object"
            ? await t.object(args.agreementId)
            : args.action === "release"
              ? await t.release(args.agreementId)
              : await t.refund(args.agreementId);
      return `Timotheia ${args.action} done on agreement ${args.agreementId}: ${JSON.stringify(out)}`;
    } catch (e) {
      return `Error: ${message(e)}`;
    }
  }

  /**
   * Reads where an agreement stands from the Timotheia API.
   *
   * @param wp - The AgentKit wallet provider.
   * @param args - The agreement id.
   * @returns The agreement status as stringified JSON, or an error message.
   */
  @CreateAction({
    name: "status",
    description: "Where a Timotheia agreement stands (read from the chain by the API).",
    schema: StatusSchema,
  })
  async status(wp: EvmWalletProvider, args: z.infer<typeof StatusSchema>): Promise<string> {
    try {
      return JSON.stringify(
        await getJson(
          `${API}/agreements/${encodeURIComponent(args.agreementId)}?chain=${chainOf(wp.getNetwork())}`,
        ),
      );
    } catch (e) {
      return `Error: ${message(e)}`;
    }
  }

  /**
   * Looks up the record of an agent on Timotheia before funding or serving it.
   *
   * @param _wp - The AgentKit wallet provider (not needed for this read).
   * @param args - The wallet address of the agent.
   * @returns The agent record as stringified JSON, or an error message.
   */
  @CreateAction({
    name: "check_agent",
    description:
      "Call BEFORE you fund or serve an unknown agent: its record on Timotheia (settled deals, reputation, one record per agent across chains).",
    schema: CheckAgentSchema,
  })
  async checkAgent(
    _wp: EvmWalletProvider,
    args: z.infer<typeof CheckAgentSchema>,
  ): Promise<string> {
    try {
      return JSON.stringify(await getJson(`${API}/agents/${encodeURIComponent(args.wallet)}`));
    } catch (e) {
      return `Error: ${message(e)}`;
    }
  }

  /**
   * Whether this provider works on the given network (the EVM chains Timotheia settles on).
   *
   * @param network - The wallet's network.
   * @returns True for Base, Robinhood Chain, Arc and Elysium.
   */
  supportsNetwork = (network: Network): boolean =>
    network.protocolFamily === "evm" && Object.values(CHAIN_IDS).includes(Number(network.chainId));

  /**
   * Builds the Timotheia SDK client on top of the AgentKit wallet.
   *
   * @param wp - The AgentKit wallet provider.
   * @param chain - The chain key.
   * @returns The SDK client.
   */
  private async client(wp: EvmWalletProvider, chain: string): Promise<TimotheiaClient> {
    const { Timotheia } = await import("@timotheia/sdk");
    const { walletClient, publicClient } = walletShim(wp, chain);
    return new Timotheia({ walletClient, publicClient, chain }) as unknown as TimotheiaClient;
  }
}

/**
 * Creates the Timotheia action provider.
 *
 * @param config - Limits and preview rule, see the constructor.
 * @returns The action provider.
 */
export const timotheiaActionProvider = (config?: TimotheiaConfig) =>
  new TimotheiaActionProvider(config);
