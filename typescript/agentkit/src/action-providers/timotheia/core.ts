// Core of the Timotheia action provider for Coinbase AgentKit (EVM chains). PURE: no network, no AgentKit or zod import, so it runs the same everywhere and is tested offline (tests/agentkit-core.cjs).
// What it adds for free, without work for the integrator: (1) a plain-language PREVIEW of the exact deal and a one-time token, (2) settle only with that token (the model has to show the preview first), (3) per-deal and rolling 24h limits.
// The token proves the preview was produced by this provider instance for exactly these parameters. It is an ordering guard: it makes the agent show the terms before money moves, it is not proof that a human said yes.
import { createHash, randomBytes } from "crypto";

// The wallet provider and the viem-style calls are duck-typed on purpose: AgentKit wallet providers differ in which methods they have.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

export const CHAIN_IDS: Record<string, number> = {
  robinhood: 4663,
  base: 8453,
  arc: 5042,
  elysium: 99901,
};
export const STABLE: Record<string, string> = {
  robinhood: "USDG",
  base: "USDC",
  arc: "USDC",
  elysium: "USDC",
};
/**
 * The chain key for an AgentKit network ({ chainId } or { networkId }); throws a plain message for chains Timotheia does not settle on.
 *
 * @param network - The AgentKit network of the wallet (chainId or networkId).
 * @returns The chain key (robinhood, base, arc or elysium).
 */
export function chainOf(
  network: { chainId?: string | number; networkId?: string } | undefined,
): string {
  const id = Number(network?.chainId);
  const hit = Object.keys(CHAIN_IDS).find(k => CHAIN_IDS[k] === id);
  if (hit) return hit;
  const nid = String(network?.networkId || "").toLowerCase();
  if (nid.startsWith("base")) return "base";
  throw new Error(
    `Timotheia settles on ${Object.keys(CHAIN_IDS).join(", ")} (EVM) in this provider. This wallet is on ${network?.networkId || network?.chainId || "an unknown network"}.`,
  );
}

export type DealInput = {
  payee: string;
  amount: string;
  block?: string;
  arbiter?: string;
  terms?: string;
  expiryHours?: number;
  windowHours?: number;
  milestones?: number;
};
export type Policy = {
  requirePreview: boolean;
  perDealMaxUsd: number | null;
  perDayMaxUsd: number | null;
};
export const DEFAULT_POLICY: Policy = {
  requirePreview: true,
  perDealMaxUsd: 100,
  perDayMaxUsd: 500,
};
export type Ledger = { at: number; usd: number }[];

const isAddr = (a: unknown) => /^0x[0-9a-fA-F]{40}$/.test(String(a || ""));
const low = (a?: string) => (a ? a.toLowerCase() : "");
const DAY = 86400;

/**
 * Validates a deal and fills in the defaults (block, expiry), with the payee and arbiter lower-cased.
 *
 * @param chain - The chain key.
 * @param d - The deal as the agent asked for it.
 * @returns The normalized deal.
 */
export function normalize(chain: string, d: DealInput) {
  if (!isAddr(d.payee)) throw new Error("payee must be a 0x address (40 hex characters).");
  if (d.arbiter !== undefined && d.arbiter !== "" && !isAddr(d.arbiter))
    throw new Error("arbiter must be a 0x address (40 hex characters).");
  if (!/^\d+(\.\d+)?$/.test(String(d.amount ?? "")) || Number(d.amount) <= 0)
    throw new Error('amount must be a positive plain decimal string in whole units, e.g. "5".');
  return {
    chain,
    block: d.block || (d.arbiter ? "arbiter_escrow" : "optimistic"),
    payee: low(d.payee),
    amount: String(Number(d.amount)),
    arbiter: low(d.arbiter) || undefined,
    terms: d.terms || "",
    expiryHours: d.expiryHours ?? 72,
    windowHours: d.windowHours,
    milestones: d.milestones,
  };
}

/**
 * Preview-before-settle token and spending limits for one provider instance.
 */
export class Guard {
  private salt = randomBytes(16).toString("hex");
  private ledger: Ledger = [];
  /**
   * Creates the guard.
   *
   * @param policy - Limits and whether a preview token is required.
   * @param now - Clock in unix seconds (replaceable in tests).
   */
  constructor(
    private policy: Policy = DEFAULT_POLICY,
    private now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}
  /**
   * The one-time token for exactly these normalized deal parameters.
   *
   * @param n - The normalized deal.
   * @returns A 16 character hex token.
   */
  tokenFor(n: ReturnType<typeof normalize>): string {
    return createHash("sha256")
      .update(this.salt + JSON.stringify(n))
      .digest("hex")
      .slice(0, 16);
  }
  /**
   * The exact terms in plain words for the human, plus the token to pass to settle. Nothing is sent.
   *
   * @param chain - The chain key.
   * @param d - The deal as the agent asked for it.
   * @returns The token, the summary in plain words, the normalized deal and the limits.
   */
  preview(chain: string, d: DealInput) {
    const n = normalize(chain, d);
    this.limits(Number(n.amount));
    const sym = STABLE[chain] || "stablecoin";
    const lines = [
      `You lock ${n.amount} ${sym} on ${chain} for payee ${n.payee}.`,
      n.arbiter ? `Arbiter: ${n.arbiter}.` : "No arbiter.",
      `Block: ${n.block}. Expiry: ${n.expiryHours} h (you can be refunded after that if the conditions are not met).`,
      n.terms ? `Terms: ${n.terms}` : "Terms: none given.",
      "Protocol fee: 0%. You pay the network gas. The funds sit in a non-custodial contract, Timotheia cannot move them.",
    ];
    return {
      token: this.tokenFor(n),
      summary: lines.join(" "),
      deal: n,
      limits: {
        perDealMaxUsd: this.policy.perDealMaxUsd,
        perDayMaxUsd: this.policy.perDayMaxUsd,
        spentLast24hUsd: this.spentToday(),
      },
    };
  }
  /**
   * Throws unless the deal is within limits and (when required) the token matches exactly these parameters. Records the spend on success.
   *
   * @param chain - The chain key.
   * @param d - The deal as the agent asked for it.
   * @param token - The token returned by preview for exactly these parameters.
   * @returns The normalized deal.
   */
  authorize(chain: string, d: DealInput, token?: string) {
    const n = normalize(chain, d);
    this.limits(Number(n.amount));
    if (this.policy.requirePreview && token !== this.tokenFor(n))
      throw new Error(
        "Call timotheia_preview_deal first with exactly these parameters, show its summary to the user, and pass its token here only after the user agrees.",
      );
    this.ledger.push({ at: this.now(), usd: Number(n.amount) });
    return n;
  }
  /**
   * What this instance has settled in the last 24 hours.
   *
   * @returns The sum in USD.
   */
  private spentToday(): number {
    const t = this.now() - DAY;
    this.ledger = this.ledger.filter(e => e.at > t);
    return this.ledger.reduce((s, e) => s + e.usd, 0);
  }
  /**
   * Throws when the deal is above the per-deal or the rolling 24 hour limit.
   *
   * @param usd - The deal amount in USD.
   */
  private limits(usd: number) {
    const p = this.policy;
    if (p.perDealMaxUsd !== null && usd > p.perDealMaxUsd)
      throw new Error(
        `This deal is ${usd} USD, above the per-deal limit of ${p.perDealMaxUsd} USD set for this agent. Ask the owner to raise the limit.`,
      );
    if (p.perDayMaxUsd !== null && this.spentToday() + usd > p.perDayMaxUsd)
      throw new Error(
        `This deal would bring the last 24 hours to ${this.spentToday() + usd} USD, above the daily limit of ${p.perDayMaxUsd} USD set for this agent.`,
      );
  }
}

/**
 * AgentKit EvmWalletProvider -> the viem-style clients the Timotheia SDK expects. A wallet provider that lacks a needed method gives a plain error when that method is called.
 *
 * @param wp - The AgentKit wallet provider.
 * @param chain - The chain key.
 * @returns A walletClient and a publicClient for the Timotheia SDK.
 */
export function walletShim(wp: Loose, chain: string) {
  const need = (name: string) => {
    if (typeof wp?.[name] !== "function")
      throw new Error(`This AgentKit wallet provider has no ${name}(), which Timotheia needs.`);
    return wp[name].bind(wp);
  };
  const id = CHAIN_IDS[chain];
  const walletClient = {
    account: { address: wp.getAddress() },
    chain: { id },
    getChainId: async () => id,
    sendTransaction: async (tx: { to: string; data?: string; value?: bigint }) =>
      need("sendTransaction")({ to: tx.to, data: tx.data || "0x", value: tx.value ?? 0n }),
    signMessage: async (a: { message: Loose }) =>
      need("signMessage")(
        typeof a.message === "string" ? a.message : (a.message?.raw ?? a.message),
      ),
    signTypedData: async (td: Loose) => need("signTypedData")(td),
  };
  const publicClient = {
    readContract: async (a: Loose) => need("readContract")(a),
    waitForTransactionReceipt: async (a: { hash: string }) =>
      need("waitForTransactionReceipt")(a.hash),
    getBalance: async (_a?: { address: string }) => need("getBalance")(),
    getCode: async (a: { address: string }) => {
      const pc = typeof wp.getPublicClient === "function" ? wp.getPublicClient() : null;
      if (!pc?.getCode)
        throw new Error(
          "This AgentKit wallet provider cannot read contract code (no getPublicClient().getCode).",
        );
      return pc.getCode(a);
    },
  };
  return { walletClient, publicClient };
}
