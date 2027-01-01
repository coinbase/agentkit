import { lookup as dnsLookup, promises as dnsPromises } from "node:dns";
import { isIP } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";
import { z } from "zod";
import { decodeEventLog, encodeFunctionData, erc20Abi, formatUnits, Hex, parseUnits } from "viem";
import { x402Client, x402HTTPClient } from "@x402/fetch";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { EvmWalletProvider } from "../../wallet-providers";
import {
  BorrowSchema,
  GetAgentRecordSchema,
  GetCreditLineSchema,
  PayX402WithCreditSchema,
  RepaySchema,
} from "./schemas";
import {
  AUTO_TERM_DAYS,
  AUTOREPAY,
  AUTOREPAY_ABI,
  DEFAULT_TERM_DAYS,
  LOAN_ACTIVE,
  POOL_ABI,
  PRIORS_API,
  PRIORS_POOL,
  REGISTRY,
  REGISTRY_ABI,
  ROBINHOOD_CHAIN_ID,
  SEAT_VAULT_V5,
  SEAT_VAULT_V5_ROOT,
  USDG,
  USDG_DECIMALS,
  V5_ABI,
  V5_DELEGATE_WAIT_S,
  V5_MAX_TERM_DAYS,
} from "./constants";
// the data fence around the seller's text
import { fenced, guarded, unfenced } from "./fence";
// one signature per purchase
import {
  MAX_BODY_BYTES,
  MAX_VALIDITY_SECONDS,
  REQUEST_TIMEOUT_MS,
  SKEW_SECONDS,
  isAbort,
  pickUsdgRequirement,
  purchaseKey,
  readCapped,
  resend,
  Sent,
  usdgClient,
} from "./payment";

/** A payment signed for a purchase and not seen settled: until it expires, the only payment sent for that purchase. */
type Signed = {
  paymentHeaders: Record<string, string>;
  validBefore: number;
  price: bigint;
  payTo: string;
  borrowed: string;
};
/** A paid request's resends while its seller answers "settlement pending", as Priors' MCP server sends them. */
const RESEND = { retries: 2, maxSleepMs: 10_000, timeoutMs: REQUEST_TIMEOUT_MS };

const usdg = (atomic: bigint) => formatUnits(atomic, USDG_DECIMALS);
const sameAddress = (a: unknown, b: string) => String(a).toLowerCase() === b.toLowerCase();
const utcDay = () => new Date().toISOString().slice(0, 10);

/**
 * Auto-borrow, set by the owner in code (never by the model): pay_x402_with_priors_credit borrows the gap on its own,
 * up to `perCall` USDG a call and `perDay` USDG a UTC day, for the `hosts` listed only (exact host names), for 14 days,
 * and only while this wallet's Autopay (AutoRepay v2) covers the new loan. The model's maxBorrow can only lower the
 * amount. The day counts what the pool lent the agent since 00:00 UTC, every loan of the agent whoever took it, as
 * well as this process's own auto-borrows, so a restart does not start the day again. While it is set, the same limits
 * and Autopay check hold borrow_from_priors, on the same count. `agents` lists the ERC-8004 ids whose loans the wallet's
 * Autopay repays: AutoRepay v2 pulls every agent's plan on a wallet from that wallet's one approval, so the check counts
 * the open loans of each one listed whose plan the wallet holds, and auto-borrow borrows only for a listed agent;
 * without it, auto-borrow borrows nothing.
 */
export type AutoBorrowOptions = {
  perCall: string;
  perDay: string;
  hosts: string[];
  agents?: number[];
};
export type PriorsOptions = { autoBorrow?: AutoBorrowOptions };

/** A refusal before anything is sent (its message is the answer). */
class Refusal extends Error {}

/** A transaction whose receipt says it reverted: it moved nothing. */
class Reverted extends Error {}

/** A transaction sent whose answer was lost: it may have gone through (its message says so, with its transaction). */
class Unconfirmed extends Error {}

/** A borrow sent whose answer was lost: it may have opened a loan, and the answer says so (its message). */
class BorrowUnconfirmed extends Error {
  /**
   * Builds the error.
   *
   * @param amount - The borrow's amount, atomic USDG.
   * @param hash - Its transaction's hash.
   * @param cause - What the wait for its receipt threw.
   */
  constructor(amount: bigint, hash: string, cause: unknown) {
    super(
      `the borrow of ${usdg(amount)} USDG was sent (transaction ${hash}) and its answer was lost (${unfenced(String(cause))}), so it may have opened a loan: check it before calling again, and repay it with repay_priors_loan before its due date`,
    );
  }
}

/** Said when a response body broke off while it was read. */
const UNREAD =
  "The response body could not be read completely (the connection failed while it was sent).";

/**
 * Atomic USDG from an amount the model gives: a plain decimal of at most 6 places, read exactly. viem's parseUnits
 * rounds a longer one to the nearest unit, so a cap of 0.0999999 would admit 0.10.
 *
 * @param value - The amount, e.g. "0.10".
 * @param name - Its argument's name, for the refusal.
 * @returns Atomic USDG.
 */
function exactUsdg(value: string, name: string): bigint {
  const s = String(value).trim();
  if (!/^\d+(\.\d+)?$/.test(s))
    throw new Refusal(`${name} must be a plain amount of USDG, such as 0.10. Nothing was sent.`);
  if ((s.split(".")[1] ?? "").length > USDG_DECIMALS)
    throw new Refusal(
      `${name} ${s} has more than ${USDG_DECIMALS} decimals, and USDG counts in millionths: give at most 6 decimals. Nothing was sent.`,
    );
  return parseUnits(s, USDG_DECIMALS);
}

/**
 * Throws unless a transaction's receipt says it succeeded: a reverted one moved nothing, and is never reported as done.
 *
 * @param receipt - The receipt the wallet provider answered.
 * @param what - What the transaction was, e.g. "repay".
 * @param hash - Its hash.
 */
function mined(receipt: unknown, what: string, hash: string): void {
  const status = (receipt as { status?: unknown } | null)?.status;
  if (status === "success" || status === 1 || status === 1n || status === "0x1") return;
  if (status === "reverted" || status === 0 || status === 0n || status === "0x0")
    throw new Reverted(`the ${what} transaction ${hash} reverted on chain: it moved nothing`);
  throw new Error(
    `the ${what} transaction ${hash} could not be confirmed (its receipt has no status): check it before acting on it`,
  );
}

/**
 * Whether an IPv4 address is not a public one: this host, private, CGNAT, link-local, test or reserved.
 *
 * @param root0 - The address's first three numbers.
 * @param root0."0" - The first.
 * @param root0."1" - The second.
 * @param root0."2" - The third.
 * @returns Whether it is not public.
 */
function v4Private([a, b, c]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

/**
 * An IPv6 address's eight 16-bit words.
 *
 * @param ip - The address.
 * @returns Its words, or null when it does not parse.
 */
function v6Words(ip: string): number[] | null {
  let s = ip.split("%")[0].toLowerCase();
  let tail: number[] = [];
  const dotted = s.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (dotted) {
    const [p, q, r, t] = dotted.slice(1).map(Number);
    tail = [(p << 8) | q, (r << 8) | t];
    s = s.slice(0, -dotted[0].length);
    if (s.endsWith(":") && !s.endsWith("::")) s = s.slice(0, -1);
  }
  const parts = s.split("::");
  if (parts.length > 2) return null;
  const words = (x: string) =>
    x ? x.split(":").map(h => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN)) : [];
  const head = words(parts[0]);
  const rest = parts.length === 2 ? words(parts[1]) : [];
  const fill = 8 - head.length - rest.length - tail.length;
  if (fill < 0 || (parts.length === 1 && fill !== 0)) return null;
  const all = [...head, ...Array(fill).fill(0), ...rest, ...tail];
  return all.some(Number.isNaN) ? null : all;
}

/**
 * Whether an IPv6 address is not a public one (an IPv4 one it carries judged as IPv4).
 *
 * @param w - Its eight 16-bit words.
 * @returns Whether it is not public.
 */
function v6Private(w: number[]): boolean {
  const v4 = (hi: number, lo: number) => v4Private([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  if (w.slice(0, 6).every(x => x === 0)) return true; // ::, ::1, and the deprecated IPv4-compatible form
  if (w.slice(0, 5).every(x => x === 0) && w[5] === 0xffff) return v4(w[6], w[7]); // IPv4-mapped
  if (
    (w[0] & 0xfe00) === 0xfc00 ||
    (w[0] & 0xffc0) === 0xfe80 ||
    (w[0] & 0xffc0) === 0xfec0 ||
    (w[0] & 0xff00) === 0xff00
  )
    return true;
  if (w[0] === 0x64 && w[1] === 0xff9b) return w[2] !== 0 || v4(w[6], w[7]); // NAT64, and its local-use range
  if (w[0] === 0x2002) return v4(w[1], w[2]); // 6to4
  return w[0] === 0x2001 && (w[1] === 0 || w[1] === 0xdb8); // Teredo, documentation
}

/**
 * Whether an address is not a public one (a string that is not an address counts as not public).
 *
 * @param ip - The address.
 * @returns Whether it is not public.
 */
function privateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return v4Private(ip.split(".").map(Number));
  if (kind === 6) {
    const w = v6Words(ip);
    return !w || v6Private(w);
  }
  return true;
}

/** The error code a connection refused by guardedFetch's lookup carries. */
const EPRIVATE = "EPRIVATE";

/**
 * The provider's own fetch: every connection checks again the addresses it resolves, so a name that answered a public
 * address to publicHost and a private one when fetch connects (DNS rebinding) is refused there, before any byte is
 * sent. IP literals skip DNS; publicHost refuses the private ones.
 *
 * @returns A fetch over undici whose connect lookup refuses any private, loopback or link-local address.
 */
function guardedFetch(): typeof fetch {
  const lookup = (
    hostname: string,
    options: { all?: boolean } | undefined,
    cb: (...a: unknown[]) => void,
  ) =>
    dnsLookup(hostname, { ...(options || {}), all: true }, (err, addrs) => {
      if (err) return cb(err);
      const list = Array.isArray(addrs)
        ? addrs
        : [{ address: String(addrs), family: isIP(String(addrs)) }];
      const bad = list.find(a => privateAddress(a.address));
      if (bad || !list.length)
        return cb(
          Object.assign(
            new Error(
              `${hostname} resolves to a private or local address (${bad?.address ?? "none"})`,
            ),
            { code: EPRIVATE, address: bad?.address },
          ),
        );
      return options?.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
    });
  const dispatcher = new Agent({ connect: { lookup: lookup as never } });
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const r = input instanceof Request ? input : new Request(input, init);
    const body = r.body ? await r.arrayBuffer() : undefined;
    const headers: [string, string][] = [];
    r.headers.forEach((value, name) => headers.push([name, value]));
    return undiciFetch(r.url, {
      method: r.method,
      headers,
      body,
      redirect: r.redirect,
      signal: r.signal,
      dispatcher,
    });
  }) as unknown as typeof fetch;
}
let defaultFetch: typeof fetch | null = null;

/**
 * The private address a connection was refused for by guardedFetch, from fetch's error.
 *
 * @param error - What fetch threw.
 * @returns The address, or null when the connection was not refused by guardedFetch.
 */
function refusedAtConnect(error: unknown): string | null {
  const cause = (error as { cause?: { code?: unknown; address?: unknown } } | null)?.cause;
  return cause?.code === EPRIVATE ? String(cause.address ?? "none") : null;
}

/**
 * Refuses, before anything is fetched, a URL whose host is a private, loopback or link-local address, a local name, or a
 * name that resolves to one: the provider fetches what the model names and hands the answer back. With the provider's
 * own fetch, the connection checks the addresses it resolves again (guardedFetch), so a DNS answer that turns private
 * between this check and the connection is refused there; this check is the clear refusal first.
 *
 * @param url - The URL to be fetched.
 */
async function publicHost(url: URL): Promise<void> {
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const no = new Refusal(
    `${url.host} is a private, loopback or link-local address, or a local name: only public https hosts are paid. Nothing was fetched or paid.`,
  );
  if (!host || host === "localhost" || /\.(localhost|local|home\.arpa)$/.test(host)) throw no;
  if (isIP(host)) {
    if (privateAddress(host)) throw no;
    return;
  }
  let found: Array<{ address: string }>;
  try {
    found = await dnsPromises.lookup(host, { all: true, verbatim: true });
  } catch (error) {
    throw new Refusal(
      `${url.host} could not be resolved (${unfenced(String((error as { code?: string })?.code ?? error))}). Nothing was fetched or paid.`,
    );
  }
  if (!found.length || found.some(a => privateAddress(a.address))) throw no;
}

/**
 * The settlement's transaction hash from an x402 payment-response header (nothing else of it).
 *
 * @param header - The header.
 * @returns The hash, or null when it carries none.
 */
function settledTx(header: string | null): string | null {
  if (!header) return null;
  try {
    const tx = JSON.parse(Buffer.from(header, "base64").toString("utf8"))?.transaction;
    return typeof tx === "string" && /^0x[0-9a-fA-F]{64}$/.test(tx) ? tx : null;
  } catch {
    return null;
  }
}

// One record per wallet for the whole process, shared by every provider object: two objects for one wallet (two
// AgentKit instances on one wallet provider, or two providers in one) keep one record of its signed payments and one
// queue of its money calls.
// One signature per purchase (./payment.ts): a payment signed for a wallet's purchase (the method, the URL as the seller
// reads it and the body: purchaseKey, keyed with the wallet's address) and not seen settled is sent again by a later
// call for that purchase, never signed again, until it expires.
// SHORTCUT: kept in this process's memory. A restart while such a payment may still settle (at most 600 s, plus
// SKEW_SECONDS) forgets it, and a call for the same purchase after the restart signs again: at most one more payment
// of at most maxPrice, to the seller the call named. Upgrade when the provider gets a place to keep state.
const unsettled = new Map<string, Signed>();
/** The money call under way for each wallet (a payment, a borrow, a repayment), from any provider object: the next one waits for it. */
const running = new Map<string, Promise<void>>();

/**
 * PriorsActionProvider gives an agent on Robinhood Chain a USDG credit line from Priors: pay an x402 URL and borrow
 * the gap when the wallet is short, borrow and repay, and read another agent's repayment record before paying it.
 */
export class PriorsActionProvider extends ActionProvider<EvmWalletProvider> {
  private readonly auto: {
    perCall: bigint;
    perDay: bigint;
    hosts: Set<string>;
    agents: bigint[] | null;
  } | null;
  // what this provider borrowed today under autoBorrow (its auto-borrows, and borrow_from_priors's), sent or about to
  // be: the borrows the pool does not list yet. The pool's own record of the agent's loans today is read before each of
  // them too (dayRoom), so a restart starts from it; another provider object of the process waits for this one's calls
  // on the same wallet (lockWallet), so the pool shows it those mined.
  private borrowedToday = { day: "", amount: 0n };

  /**
   * Constructor for the PriorsActionProvider.
   *
   * @param fetchImpl - The fetch used for Priors' API and the x402 URLs. By default the provider's own (guardedFetch),
   * whose connections check the addresses they resolve; one given here is used as it is, its connections the caller's
   * to check (tests give their sellers here).
   * @param options - `autoBorrow` (off unless given): see AutoBorrowOptions.
   */
  constructor(
    private readonly fetchImpl: typeof fetch = (defaultFetch ??= guardedFetch()),
    options: PriorsOptions = {},
  ) {
    super("priors", []);
    const a = options.autoBorrow;
    if (!a) {
      this.auto = null;
      return;
    }
    // the owner's limits, read exactly as the model's amounts are: more than 6 decimals is refused, never rounded
    const limit = (value: string, name: string) => {
      try {
        return exactUsdg(value, name);
      } catch (error) {
        throw new Error(String((error as Error).message).replace(/ Nothing was sent\.$/, ""));
      }
    };
    const perCall = limit(a.perCall, "autoBorrow.perCall");
    const perDay = limit(a.perDay, "autoBorrow.perDay");
    if (perCall <= 0n) throw new Error("autoBorrow.perCall must be above 0");
    if (perDay < perCall) throw new Error("autoBorrow.perDay must be at least autoBorrow.perCall");
    const hosts = (a.hosts ?? []).map(h => String(h).trim().toLowerCase());
    if (!hosts.length || hosts.some(h => !/^[a-z0-9.-]+(:\d{1,5})?$/.test(h)))
      throw new Error(
        'autoBorrow.hosts must list the host names it may borrow to pay, e.g. ["models.example"]',
      );
    const agents = a.agents;
    if (
      agents !== undefined &&
      (!Array.isArray(agents) ||
        !agents.length ||
        agents.some(id => typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0))
    )
      throw new Error(
        "autoBorrow.agents must list the ERC-8004 ids whose loans this wallet's Autopay repays, e.g. [437]",
      );
    this.auto = {
      perCall,
      perDay,
      hosts: new Set(hosts),
      agents: agents ? agents.map(BigInt) : null,
    };
  }

  /**
   * Reads an agent's Priors repayment record.
   *
   * @param _walletProvider - The wallet provider (unused: the record is public).
   * @param args - The agent id.
   * @returns The record in plain words, or an error message.
   */
  @CreateAction({
    name: "get_priors_agent_record",
    description: `
This tool reads an ERC-8004 agent's repayment record on Priors: loans repaid, late repayments, defaults and score.
Use it before paying or hiring another agent. It moves no money.

Inputs:
- agentId: the agent's ERC-8004 id on Robinhood Chain.`,
    schema: GetAgentRecordSchema,
  })
  async getAgentRecord(
    _walletProvider: EvmWalletProvider,
    args: z.infer<typeof GetAgentRecordSchema>,
  ): Promise<string> {
    try {
      const { status, json } = await this.readApi(`/api/check?agent=${args.agentId}`);
      if (json === null) return `Error: Priors answered HTTP ${status} for agent #${args.agentId}.`;
      const body = json as {
        agents?: Array<{
          name?: string;
          record?: Record<string, unknown>;
          scoreV2?: Record<string, unknown>;
        }>;
      };
      const a = body.agents?.[0];
      if (!a || !a.record) return `Agent #${args.agentId} has no Priors record.`;
      const r = a.record;
      // the name is the agent's owner's own words: one line, no fence marker however spelt; the rung's name as well
      const name = a.name ? unfenced(String(a.name).slice(0, 100)) : "";
      const rung = unfenced(String(a.scoreV2?.rungName ?? "n/a").slice(0, 100));
      return guarded(
        [
          `Agent #${args.agentId}${name ? ` (${name})` : ""} on Priors:`,
          `- loans repaid: ${r.loansRepaid ?? 0} (${r.volumeRepaidUsdg ?? 0} USDG), open loans: ${r.activeLoans ?? 0}`,
          `- defaulted: ${r.defaulted ? "yes" : "no"}${r.frozen ? ", frozen" : ""}`,
          `- late repayments: ${a.scoreV2?.lateRepayments ?? 0}, Score v2: ${a.scoreV2?.score ?? "n/a"} (${rung})`,
          `A record shows how the agent repaid loans on Priors, not whether its service is good.`,
        ].join("\n"),
      );
    } catch (error) {
      return `Error reading agent #${args.agentId}'s record: ${unfenced(String(error))}`;
    }
  }

  /**
   * Reads an agent's Priors credit line.
   *
   * @param _walletProvider - The wallet provider (unused: the line is public).
   * @param args - The agent id.
   * @returns The line in plain words, or an error message.
   */
  @CreateAction({
    name: "get_priors_credit_line",
    description: `
This tool reads an agent's Priors credit line: its size, what is drawn and what is available to borrow. It moves no money.

Inputs:
- agentId: the agent's ERC-8004 id on Robinhood Chain.`,
    schema: GetCreditLineSchema,
  })
  async getCreditLine(
    _walletProvider: EvmWalletProvider,
    args: z.infer<typeof GetCreditLineSchema>,
  ): Promise<string> {
    try {
      const { status, json } = await this.readApi(`/api/hub/agent?id=${args.agentId}`);
      if (json === null) return `Error: Priors answered HTTP ${status} for agent #${args.agentId}.`;
      const body = json as {
        agent?: {
          line?: { limit?: number; drawn?: number; available?: number };
          activeLoans?: number;
        };
      };
      const line = body.agent?.line;
      if (!line) return `Agent #${args.agentId} has no Priors line.`;
      const fmt = (n?: number) => usdg(BigInt(Math.round(Number(n ?? 0))));
      return `Agent #${args.agentId}'s Priors line: ${fmt(line.limit)} USDG, drawn ${fmt(line.drawn)}, available ${fmt(line.available)}; open loans: ${body.agent?.activeLoans ?? 0}.`;
    } catch (error) {
      return `Error reading agent #${args.agentId}'s line: ${unfenced(String(error))}`;
    }
  }

  /**
   * Borrows USDG from the agent's Priors line into this wallet.
   *
   * @param walletProvider - The wallet provider: the agent's owner or its registry wallet.
   * @param args - The agent id, the amount and the term.
   * @returns The loan, or an error message.
   */
  @CreateAction({
    name: "borrow_from_priors",
    description: `
This tool borrows USDG from the agent's Priors credit line into this wallet, on Robinhood Chain. Real money: the loan
must be repaid (principal and fee) before its due date, or the agent's record ends in a default.

Inputs:
- agentId: the agent's ERC-8004 id; this wallet must be its owner or its registry wallet.
- amount: USDG to borrow, e.g. 1.5 (at least the pool's minimum loan).
- days: the loan term in days (default 7; at most 10 on a SeatVaultV5 line).
When the provider was set up with autoBorrow, this borrow is held to the owner's limits too (its amount per call and per
day, counted with the pay action's own borrows), and only while Autopay covers the loan.`,
    schema: BorrowSchema,
  })
  async borrow(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof BorrowSchema>,
  ): Promise<string> {
    try {
      const amount = exactUsdg(args.amount, "amount");
      const auto = this.auto;
      const loan = await this.onePerWallet(walletProvider, () =>
        auto
          ? this.borrowHeld(walletProvider, args.agentId, amount, args.days, auto)
          : this.borrowAmount(walletProvider, args.agentId, amount, args.days),
      );
      return `Borrowed ${usdg(loan.amount)} USDG from agent #${args.agentId}'s Priors line: loan #${loan.loanId}, fee ${usdg(loan.fee)} USDG, due ${loan.dueAt}. Transaction: ${loan.hash}`;
    } catch (error) {
      if (error instanceof Refusal || error instanceof Unconfirmed)
        return `Error: ${error.message}`;
      if (error instanceof BorrowUnconfirmed) return `Error: ${error.message}.`;
      return `Error borrowing from Priors: ${unfenced(String(error))}`;
    }
  }

  /**
   * Repays a Priors loan in full from this wallet.
   *
   * @param walletProvider - The wallet provider.
   * @param args - The loan id.
   * @returns The repayment, or an error message.
   */
  @CreateAction({
    name: "repay_priors_loan",
    description: `
This tool repays a Priors loan in full (principal and fee) from this wallet's USDG on Robinhood Chain. Real money. Only a
loan of an agent this wallet owns or is the declared wallet of, taken by its current owner, is repaid.

Inputs:
- loanId: the loan to repay.
- agentId: the agent whose loan it is (optional; a loan of another agent is refused).`,
    schema: RepaySchema,
  })
  async repay(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof RepaySchema>,
  ): Promise<string> {
    // one money call at a time per wallet (lockWallet)
    const release = await this.lockWallet(walletProvider);
    try {
      const loan = (await walletProvider.readContract({
        address: PRIORS_POOL,
        abi: POOL_ABI,
        functionName: "getLoan",
        args: [BigInt(args.loanId)],
      })) as { agentId: bigint; principal: bigint; fee: bigint; owner: string; status: number };
      if (Number(loan.status) !== LOAN_ACTIVE) return `Error: loan #${args.loanId} is not active.`;
      if (args.agentId !== undefined && BigInt(args.agentId) !== BigInt(loan.agentId))
        return `Error: loan #${args.loanId} belongs to agent #${loan.agentId}, not #${args.agentId}. Nothing was repaid.`;
      // The pool lets anyone repay any loan: this wallet's USDG goes only to a loan of an agent it acts for (its owner or
      // declared wallet), opened by the owner it has now (a loan taken while someone else held the agent is theirs)
      const holder = await this.control(walletProvider, BigInt(loan.agentId), "repaid");
      if (String(loan.owner).toLowerCase() !== holder.toLowerCase())
        return `Error: loan #${args.loanId} was opened by ${loan.owner}, which held agent #${loan.agentId} then; its owner now (${holder}) did not take it. Nothing was repaid.`;
      const due = loan.principal + loan.fee;
      const me = walletProvider.getAddress() as Hex;
      const balance = (await walletProvider.readContract({
        address: USDG,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [me],
      })) as bigint;
      if (balance < due)
        return `Error: repaying loan #${args.loanId} needs ${usdg(due)} USDG, the wallet holds ${usdg(balance)}.`;
      const allowance = (await walletProvider.readContract({
        address: USDG,
        abi: erc20Abi,
        functionName: "allowance",
        args: [me, PRIORS_POOL],
      })) as bigint;
      if (allowance < due) {
        const approve = await walletProvider.sendTransaction({
          to: USDG,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [PRIORS_POOL, due],
          }),
        });
        // sent: a lost answer is said with its transaction, as the borrow's
        let approved: Awaited<ReturnType<EvmWalletProvider["waitForTransactionReceipt"]>>;
        try {
          approved = await walletProvider.waitForTransactionReceipt(approve);
        } catch (error) {
          throw new Unconfirmed(
            `the USDG approval of ${usdg(due)} USDG for loan #${args.loanId}'s repay was sent (transaction ${approve}) and its answer was lost (${unfenced(String(error))}), so it may have gone through. The repay was not sent: nothing was repaid. Check that transaction before calling again.`,
          );
        }
        mined(approved, "USDG approval", approve);
      }
      const hash = await walletProvider.sendTransaction({
        to: PRIORS_POOL,
        data: encodeFunctionData({
          abi: POOL_ABI,
          functionName: "repay",
          args: [BigInt(args.loanId), loan.agentId, due],
        }),
      });
      let receipt: Awaited<ReturnType<EvmWalletProvider["waitForTransactionReceipt"]>>;
      try {
        receipt = await walletProvider.waitForTransactionReceipt(hash);
      } catch (error) {
        throw new Unconfirmed(
          `the repay of loan #${args.loanId} (${usdg(due)} USDG) was sent (transaction ${hash}) and its answer was lost (${unfenced(String(error))}), so it may have repaid the loan: check that transaction before calling again.`,
        );
      }
      mined(receipt, "repay", hash);
      return `Repaid Priors loan #${args.loanId}: ${usdg(due)} USDG. Transaction: ${hash}`;
    } catch (error) {
      if (error instanceof Refusal || error instanceof Unconfirmed)
        return `Error: ${error.message}`;
      return `Error repaying loan #${args.loanId}: ${unfenced(String(error))}`;
    } finally {
      release();
    }
  }

  /**
   * Pays an x402 URL in USDG on Robinhood Chain, borrowing the gap from the Priors line when the wallet is short.
   *
   * @param walletProvider - The wallet provider: the agent's owner or its registry wallet.
   * @param args - The URL, the agent id, the most to pay and the most to borrow.
   * @returns What was paid and borrowed and the response, or an error message.
   */
  @CreateAction({
    name: "pay_x402_with_priors_credit",
    description: `
This tool fetches a URL that charges per call with x402 (HTTP 402) and pays it in USDG on Robinhood Chain from this
wallet, with GET, or with POST and a body (an OpenAI-style chat completion, for one). If the wallet is short of the
price, it first borrows the gap from the agent's Priors line, only when maxBorrow covers it, or, when the provider was
set up with autoBorrow, on its own within the owner's limits while Autopay covers the loan. Real money: confirm the URL,
the price and the most to borrow with the user first. It signs one payment per purchase: while a payment it signed may
still settle, a call for the same purchase (the same method, URL and body) sends that payment again, never a new one.

Inputs:
- url: the https URL.
- agentId: the agent's ERC-8004 id whose line may be drawn.
- maxPrice: the most to pay for this call, in USDG (e.g. 0.10).
- maxBorrow: the most to borrow if the wallet is short, in USDG (default 0: never borrow; with autoBorrow, its amount
  per call, which this can only lower).
- days: the term of a loan taken for the gap (default 7; with autoBorrow always 14, the owner's, whatever this says,
  or 10 on a SeatVaultV5 line).
- method, body: POST and its body (default GET with no body).`,
    schema: PayX402WithCreditSchema,
  })
  async payX402WithCredit(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof PayX402WithCreditSchema>,
  ): Promise<string> {
    // a loan taken for the gap stays in the answer, whatever happens to the payment after it
    let borrowed = "";
    try {
      if (!/^https:\/\//i.test(args.url)) return "Error: only https URLs are paid.";
      await publicHost(new URL(args.url));
      const method = args.method ?? (args.body !== undefined ? "POST" : "GET");
      if (method === "GET" && args.body !== undefined)
        return "Error: a GET request cannot carry a body: use POST.";
      let json = false;
      if (args.body !== undefined) {
        try {
          JSON.parse(args.body);
          json = true;
        } catch {
          json = false;
        }
      }
      // a redirect is never followed, the paid request's included (its signed payment would go with it)
      const init = (): RequestInit =>
        args.body !== undefined
          ? {
              method,
              body: args.body,
              headers: { "content-type": json ? "application/json" : "text/plain; charset=utf-8" },
              redirect: "manual",
            }
          : { method, redirect: "manual" };
      const maxPrice = exactUsdg(args.maxPrice, "maxPrice");
      // autoBorrow: the owner's amount per call, which the model's maxBorrow can only lower, and only for its hosts
      const auto = this.auto;
      const host = new URL(args.url).host.toLowerCase();
      const autoHere = !!auto && auto.hosts.has(host);
      const named = exactUsdg(args.maxBorrow ?? "0", "maxBorrow");
      const maxBorrow = !auto
        ? named
        : !autoHere
          ? 0n
          : args.maxBorrow === undefined || named > auto.perCall
            ? auto.perCall
            : named;
      // autoBorrow: the owner's term, 14 days, whatever the model names; otherwise the term asked
      const days = auto ? AUTO_TERM_DAYS : (args.days ?? DEFAULT_TERM_DAYS);
      const me = walletProvider.getAddress() as Hex;
      const purchase = `${me.toLowerCase()} ${await purchaseKey(new Request(args.url, init()))}`;
      return await this.onePerWallet(walletProvider, async () => {
        // a payment signed for this purchase that may still settle is sent again, before anything is probed or borrowed
        const now = Math.floor(Date.now() / 1000);
        for (const [k, v] of unsettled)
          if (v.validBefore + SKEW_SECONDS <= now) unsettled.delete(k);
        const out = unsettled.get(purchase);
        if (out) {
          // held first to this call's maxPrice, as the payment it would sign is: one signed and kept, then never sent
          // (its request lost before it reached the seller), reaches the seller through the call that sends it. Above
          // it nothing is sent, and it stays kept until it expires.
          if (out.price > maxPrice) {
            const until = new Date((out.validBefore + SKEW_SECONDS) * 1000)
              .toISOString()
              .replace(/\.\d{3}Z$/, "Z");
            return guarded(
              `Error: the payment of ${usdg(out.price)} USDG to ${out.payTo} signed earlier for this purchase was not sent: it is above this call's maxPrice ${args.maxPrice}. It stays kept until ${until}: a call for this purchase within its maxPrice sends that same payment, never a new one. Nothing was paid.`,
            );
          }
          const r = await resend(args.url, out.paymentHeaders, {
            ...RESEND,
            init: init(),
            fetchImpl: this.fetchImpl,
          });
          if (r.response.ok) unsettled.delete(purchase);
          const first = out.borrowed ? `Its first attempt: ${out.borrowed}` : "\n";
          return guarded(
            `No new payment was signed: the payment of ${usdg(out.price)} USDG to ${out.payTo} signed earlier for this purchase was sent again. ${first}${await this.outcome(r, out, SKEW_SECONDS)}`,
          );
        }
        // the probe, its body included, within REQUEST_TIMEOUT_MS: the wallet's other money calls wait for this one
        let probe: Response;
        try {
          probe = await this.fetchImpl(args.url, {
            ...init(),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          });
        } catch (error) {
          if (isAbort(error))
            throw new Refusal(
              `${host} did not answer within ${REQUEST_TIMEOUT_MS / 1000} s. Nothing was signed or paid.`,
            );
          const at = refusedAtConnect(error);
          if (at !== null)
            throw new Refusal(
              `${host} resolved to a private, loopback or link-local address when connecting (${at}), after it resolved to a public one when checked: refused, no connection made. Nothing was fetched or paid.`,
            );
          throw error;
        }
        if (probe.status >= 300 && probe.status < 400) {
          const to = probe.headers.get("location");
          return guarded(
            `The URL answered a redirect (HTTP ${probe.status}), not followed: nothing was paid.${to ? `\n${fenced(to.slice(0, 500), "redirect target")}` : ""}`,
          );
        }
        if (probe.status !== 402) {
          let text = "";
          let unread = false;
          try {
            ({ text } = await readCapped(probe));
          } catch {
            unread = true;
          }
          return guarded(
            `No payment asked (HTTP ${probe.status}). Response:\n${fenced(text.slice(0, 2000), "response body")}${unread ? `\n${UNREAD}` : ""}`,
          );
        }
        // the 402 (the PAYMENT-REQUIRED header, else a v2 body), and its requirement: exact USDG on Robinhood Chain by
        // EIP-3009, on USDG's own EIP-712 domain, to a 0x payTo
        const http = new x402HTTPClient(new x402Client());
        let body: { x402Version?: unknown; accepts?: unknown } | undefined;
        try {
          const { text } = await readCapped(probe);
          body = text ? JSON.parse(text) : undefined;
        } catch {
          body = undefined;
        }
        let required: ReturnType<typeof http.getPaymentRequiredResponse> | null;
        try {
          required = http.getPaymentRequiredResponse(n => probe.headers.get(n), body);
        } catch {
          required =
            body && body.x402Version === 2 && Array.isArray(body.accepts)
              ? (body as ReturnType<typeof http.getPaymentRequiredResponse>)
              : null;
        }
        const requirement =
          required && required.x402Version === 2 ? pickUsdgRequirement(required.accepts) : null;
        if (!required || !requirement)
          return "Error: the URL asks for no USDG payment on Robinhood Chain (x402 v2 exact, EIP-3009).";
        const price = BigInt(requirement.amount);
        if (price > maxPrice)
          return `Error: the URL asks ${usdg(price)} USDG, above maxPrice ${args.maxPrice}. Nothing was paid.`;
        const payTo = String(requirement.payTo);
        // the client that signs (usdgClient): USDG on Robinhood Chain only, at most the probed price, an authorization
        // valid at most 600 s; asked before anything is borrowed whether it signs this requirement (a refusal at signing
        // time must never come after a loan)
        const client = usdgClient(walletProvider.toSigner(), price);
        try {
          (
            client as unknown as { selectPaymentRequirements(v: number, r: unknown[]): unknown }
          ).selectPaymentRequirements(2, [requirement]);
        } catch {
          return "Error: x402 would not sign the requirement this URL asks for. Nothing was borrowed or paid.";
        }
        const balance = (await walletProvider.readContract({
          address: USDG,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [me],
        })) as bigint;
        if (balance < price) {
          const params = (await walletProvider.readContract({
            address: PRIORS_POOL,
            abi: POOL_ABI,
            functionName: "getParams",
          })) as { minLoan: bigint; maxTerm: bigint };
          const gap = price - balance;
          const amount = gap > params.minLoan ? gap : params.minLoan;
          if (auto && !autoHere)
            return `Error: the wallet holds ${usdg(balance)} USDG, short of ${usdg(price)}, and auto-borrow borrows only to pay ${[...auto.hosts].join(", ")}. Nothing was borrowed or paid.`;
          const unlisted = auto ? this.unlisted(args.agentId) : null;
          if (unlisted)
            return `Error: the wallet holds ${usdg(balance)} USDG, short of ${usdg(price)}, and ${unlisted} Nothing was borrowed or paid.`;
          if (amount > maxBorrow) {
            return `Error: the wallet holds ${usdg(balance)} USDG, short of ${usdg(price)}; borrowing ${usdg(amount)} (the pool's minimum loan is ${usdg(params.minLoan)}) is above ${auto ? `the most this call may borrow, ${usdg(maxBorrow)}` : `maxBorrow ${args.maxBorrow || "0"}`}. Nothing was paid.`;
          }
          // auto: the day's room is taken here, before any await, so two calls running at once never both pass the
          // limit; it is given back whenever the borrow stops before its transaction is sent (refused, a read failing,
          // the wallet's control at the pool refused or unread) and when its receipt says it reverted (it moved
          // nothing); a borrow whose sending began otherwise stays counted (its answer may be lost: it may have opened
          // a loan). Before it is sent, what the pool lent the agent today is checked against the same limit
          // (dayRoom), so a restart, which starts this count at 0, does not start the day again
          let reserved: { day: string; amount: bigint } | null = null;
          let sending = false;
          if (auto) {
            const today = utcDay();
            if (this.borrowedToday.day !== today) this.borrowedToday = { day: today, amount: 0n };
            if (this.borrowedToday.amount + amount > auto.perDay)
              return `Error: the wallet holds ${usdg(balance)} USDG, short of ${usdg(price)}, and auto-borrow's limit of ${usdg(auto.perDay)} USDG a day has ${usdg(auto.perDay - this.borrowedToday.amount)} left, after what this process borrowed today, less than ${usdg(amount)}. Nothing was borrowed or paid.`;
            this.borrowedToday.amount += amount;
            reserved = { day: today, amount };
          }
          const day = reserved?.day ?? "";
          // auto: 14 days, brought down to the pool's maxTerm (and on a SeatVaultV5 line to its 10 days, borrowAmount);
          // otherwise the term asked, as before
          const termDays =
            auto && params.maxTerm !== undefined && BigInt(days) * 86400n > BigInt(params.maxTerm)
              ? Number(BigInt(params.maxTerm) / 86400n)
              : days;
          const loan = await this.borrowAmount(
            walletProvider,
            args.agentId,
            amount,
            termDays,
            auto
              ? async (fee: bigint) => {
                  await this.autopayCovers(walletProvider, args.agentId, amount + fee);
                  await this.dayRoom(walletProvider, args.agentId, amount, auto.perDay, day);
                }
              : undefined,
            "borrowed or paid",
            () => {
              sending = true; // the borrow's transaction is sent right after this
            },
            !!auto,
          ).catch((error: unknown) => {
            if (
              reserved &&
              (!sending || error instanceof Reverted) &&
              this.borrowedToday.day === reserved.day
            )
              this.borrowedToday.amount -= reserved.amount;
            throw error;
          });
          borrowed = `Borrowed ${usdg(loan.amount)} USDG first: loan #${loan.loanId}, fee ${usdg(loan.fee)}, due ${loan.dueAt} (transaction ${loan.hash}). ${auto ? "Auto-borrow: Autopay repays it from this wallet in its window, the last hours before it is due; keep its due in the wallet by then." : "Repay it with repay_priors_loan before then."}\n`;
        }
        // the one signature for this purchase: the requirement probed (checked against maxPrice, and borrowed for), kept
        // before it leaves, and from then on only sent again (resend: once the payment may be out, a dropped connection
        // or a timeout is an answer, never an error that loses it)
        const payload = await client.createPaymentPayload({ ...required, accepts: [requirement] });
        const validBefore = Number(
          (payload.payload as { authorization?: { validBefore?: unknown } }).authorization
            ?.validBefore,
        );
        const signed: Signed = {
          paymentHeaders: http.encodePaymentSignatureHeader(payload),
          validBefore: Number.isSafeInteger(validBefore) ? validBefore : now + MAX_VALIDITY_SECONDS,
          price,
          payTo,
          borrowed,
        };
        unsettled.set(purchase, signed);
        const r = await resend(args.url, signed.paymentHeaders, {
          ...RESEND,
          init: init(),
          fetchImpl: this.fetchImpl,
        });
        if (r.response.ok) unsettled.delete(purchase);
        return guarded(`${borrowed}${await this.outcome(r, signed, SKEW_SECONDS)}`);
      });
    } catch (error) {
      if (error instanceof Refusal) return guarded(`${borrowed}Error: ${error.message}`);
      if (error instanceof BorrowUnconfirmed)
        return guarded(`Error: ${error.message}. Nothing was signed or paid.`);
      if (error instanceof Unconfirmed)
        return guarded(`Error: ${error.message} Nothing was signed or paid.`);
      return guarded(
        `${borrowed}Error paying ${unfenced(args.url)} with Priors credit: ${unfenced(String(error))}`,
      );
    }
  }

  /**
   * Checks if the action provider supports the given network: Robinhood Chain only.
   *
   * @param network - The network to check.
   * @returns True on Robinhood Chain (chain id 4663).
   */
  supportsNetwork = (network: Network) =>
    network.protocolFamily === "evm" && String(network.chainId) === ROBINHOOD_CHAIN_ID;

  /**
   * Reads Priors' public API: within REQUEST_TIMEOUT_MS, its body included, no redirect followed, and at most
   * MAX_BODY_BYTES of the body read.
   *
   * @param path - The path and query to read, on PRIORS_API.
   * @returns The HTTP status, and the JSON answered (null when the status is not a 2xx).
   */
  private async readApi(path: string): Promise<{ status: number; json: unknown }> {
    const res = await this.fetchImpl(`${PRIORS_API}${path}`, {
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { status: res.status, json: null };
    }
    const { text, cut } = await readCapped(res);
    if (cut) throw new Error(`Priors' answer is over ${MAX_BODY_BYTES / 1024} KB`);
    return { status: res.status, json: JSON.parse(text) };
  }

  /**
   * Why auto-borrow does not borrow for `agentId`: autoBorrow.agents is not set, or does not list it.
   *
   * @param agentId - The agent id.
   * @returns The refusal's words, or null when it may.
   */
  private unlisted(agentId: number): string | null {
    const agents = this.auto?.agents;
    if (!agents)
      return "auto-borrow borrows only for the agents listed in autoBorrow.agents, which is not set: list there every agent whose loans this wallet's Autopay repays (each plan on this wallet is paid from its one approval), e.g. agents: [437].";
    if (!agents.includes(BigInt(agentId)))
      return `auto-borrow borrows only for the agents listed in autoBorrow.agents (${agents.map(id => `#${id}`).join(", ")}), and agent #${agentId} is not one.`;
    return null;
  }

  /**
   * Auto-borrow's condition, read before the borrow is sent: this wallet is the agent's declared wallet, its Autopay
   * plan is on and set under the agent's current owner and key, not held or paused, its limit per loan is at least
   * `due`, and its USDG approval to AutoRepay covers `due` on top of the open loans it already repays: those of every
   * agent in autoBorrow.agents whose plan on this wallet is on, each within its plan's limit. Throws a Refusal saying
   * what to turn on otherwise.
   *
   * @param walletProvider - The wallet provider.
   * @param agentId - The agent id.
   * @param due - The new loan's principal plus fee, atomic USDG.
   */
  private async autopayCovers(walletProvider: EvmWalletProvider, agentId: number, due: bigint) {
    const me = walletProvider.getAddress() as Hex;
    const id = BigInt(agentId);
    const read = (
      address: Hex,
      abi: typeof REGISTRY_ABI | typeof AUTOREPAY_ABI | typeof erc20Abi,
      functionName: string,
      args: unknown[] = [],
    ) =>
      walletProvider.readContract({
        address,
        abi,
        functionName,
        args,
      } as never) as Promise<unknown>;
    const [wallet, owner, plan, epoch, held, pausedUntil, allowance] = (await Promise.all([
      read(REGISTRY, REGISTRY_ABI, "getAgentWallet", [id]),
      read(REGISTRY, REGISTRY_ABI, "ownerOf", [id]),
      read(AUTOREPAY, AUTOREPAY_ABI, "planOf", [me, id]),
      read(AUTOREPAY, AUTOREPAY_ABI, "epochOf", [id]),
      read(AUTOREPAY, AUTOREPAY_ABI, "held", [me]),
      read(AUTOREPAY, AUTOREPAY_ABI, "pausedUntil"),
      read(USDG, erc20Abi, "allowance", [me, AUTOREPAY]),
    ])) as [
      string,
      string,
      readonly [number | bigint, string, boolean, boolean, boolean, number | bigint],
      readonly [number | bigint, boolean],
      boolean,
      bigint,
      bigint,
    ];
    const no = (why: string) =>
      new Refusal(
        `auto-borrow borrows only when Autopay covers the new loan (${usdg(due)} USDG due), and ${why}. Nothing was borrowed or paid. Turn Autopay on for this wallet with a limit of at least ${usdg(due)} USDG per loan (Go mode, or @priors/mcp's autopay_on).`,
      );
    const [cap, planOwner, on, , , planEpoch] = plan;
    if (!sameAddress(wallet, me))
      throw no(`this wallet is not agent #${agentId}'s declared wallet`);
    // AutoRepayV2 pays a wallet plan only from a declared wallet that is not the agent's owner (_walletPart: wallet !=
    // l.owner); register() declares its caller, so an agent minted from this wallet has no wallet plan that pays
    if (sameAddress(owner, me))
      throw new Refusal(
        `auto-borrow borrows only when Autopay covers the new loan (${usdg(due)} USDG due), and agent #${agentId}'s declared wallet is its owner's own address (this wallet): AutoRepay never repays from that address under a wallet plan, so no plan covers the loan. Nothing was borrowed or paid. Declare a key of the agent's own as its wallet (the registry's setAgentWallet) and turn Autopay on from that key, or repay by hand.`,
      );
    if (!on) throw no("Autopay is off for this wallet");
    if (!sameAddress(planOwner, owner) || BigInt(planEpoch) !== BigInt(epoch[0]))
      throw no("this wallet's Autopay plan was set under an earlier owner or key of the agent");
    if (held) throw no("Autopay is on hold for this wallet");
    if (BigInt(pausedUntil) > BigInt(Math.floor(Date.now() / 1000)))
      throw no("Autopay is paused by the Safe");
    if (BigInt(cap) < due) throw no(`Autopay's limit is ${usdg(BigInt(cap))} USDG per loan`);
    // what the open loans already need from that approval: AutoRepay v2 keeps a plan per wallet and agent and pulls each
    // from the wallet's one approval, so every agent of autoBorrow.agents whose plan on this wallet is on counts, each
    // of its active loans within its plan's limit (unlisted() has refused an agent not listed)
    let owed = 0n;
    for (const other of this.auto?.agents ?? [id]) {
      const [otherCap, , otherOn] =
        other === id
          ? plan
          : ((await read(AUTOREPAY, AUTOREPAY_ABI, "planOf", [me, other])) as typeof plan);
      if (!otherOn) continue;
      const ids = (await walletProvider.readContract({
        address: PRIORS_POOL,
        abi: POOL_ABI,
        functionName: "loansOf",
        args: [other],
      })) as readonly bigint[];
      for (const loanId of ids) {
        const l = (await walletProvider.readContract({
          address: PRIORS_POOL,
          abi: POOL_ABI,
          functionName: "getLoan",
          args: [loanId],
        })) as { principal: bigint; fee: bigint; status: number };
        const loanDue = BigInt(l.principal) + BigInt(l.fee);
        if (Number(l.status) === LOAN_ACTIVE && loanDue <= BigInt(otherCap)) owed += loanDue;
      }
    }
    if (BigInt(allowance) < owed + due)
      throw no(
        `Autopay may pull ${usdg(BigInt(allowance))} USDG from this wallet, and its open loans already need ${usdg(owed)} USDG`,
      );
  }

  /**
   * Auto-borrow's day limit as the pool records the day: `amount` more on top of what the pool lent agent `agentId`
   * since 00:00 UTC of `day` must stay within `perDay`. Every loan of the agent issued that day counts, whoever took it
   * (the pool records the agent and its owner, not the key that borrowed), so a restart, or another process of this
   * wallet, starts the day where the pool is; that can only lower auto-borrow's room. A read that fails, or a loan whose
   * record does not read as one, refuses (nothing is sent). The pool lists an agent's loans oldest first (CreditPoolV2
   * appends each in borrow), so they are read from the newest back to the first one issued before the day.
   *
   * SHORTCUT: what the pool shows: a borrow another process sent and the chain has not mined yet is not seen, and after a
   * restart a provider that auto-borrows for several agents counts each agent's own loans only (its count across agents
   * starts again). Upgrade when the provider gets a place to keep state, or on a report of either.
   *
   * @param walletProvider - The wallet provider.
   * @param agentId - The agent id.
   * @param amount - The borrow about to be sent, atomic USDG.
   * @param perDay - The owner's limit a UTC day, atomic USDG.
   * @param day - The UTC day the borrow counts in (YYYY-MM-DD).
   */
  private async dayRoom(
    walletProvider: EvmWalletProvider,
    agentId: number,
    amount: bigint,
    perDay: bigint,
    day: string,
  ) {
    const id = BigInt(agentId);
    let lent = 0n;
    try {
      const start = BigInt(Date.parse(`${day}T00:00:00Z`) / 1000);
      const ids = (await walletProvider.readContract({
        address: PRIORS_POOL,
        abi: POOL_ABI,
        functionName: "loansOf",
        args: [id],
      })) as readonly bigint[];
      for (let i = ids.length - 1; i >= 0; i--) {
        const l = (await walletProvider.readContract({
          address: PRIORS_POOL,
          abi: POOL_ABI,
          functionName: "getLoan",
          args: [ids[i]],
        })) as { principal: bigint; issuedAt: bigint };
        if (BigInt(l.issuedAt) < start) break;
        lent += BigInt(l.principal);
      }
    } catch (error) {
      throw new Refusal(
        `auto-borrow's day limit could not be checked: agent #${agentId}'s loans of today could not be read from the pool (${unfenced(String(error))}). Nothing was borrowed or paid.`,
      );
    }
    if (lent + amount > perDay)
      throw new Refusal(
        `auto-borrow's limit of ${usdg(perDay)} USDG a day has ${usdg(lent < perDay ? perDay - lent : 0n)} left: the pool lent agent #${agentId} ${usdg(lent)} USDG since 00:00 UTC (every loan of the agent today counts, whoever took it, so a restart does not start the day again), less than ${usdg(amount)}. Nothing was borrowed or paid.`,
      );
  }

  /**
   * Before this wallet's money moves for agent `agentId` (a borrow into it, a repayment from it), Priors' own client
   * rule (needController): the wallet controls the agent at the pool AND is its current owner or its declared
   * ERC-8004 wallet. The pool lets an owner name any address its delegate with no word from that address, so being a
   * controller is no proof this wallet acts for that owner; the declared wallet is set only by that wallet's own
   * signature naming the owner, and a transfer clears it. Throws a Refusal (nothing sent) otherwise.
   *
   * @param walletProvider - The wallet provider.
   * @param agentId - The agent id.
   * @param did - What did not happen when refused ("repaid", "borrowed").
   * @returns The agent's current owner.
   */
  private async control(
    walletProvider: EvmWalletProvider,
    agentId: bigint,
    did: string,
  ): Promise<string> {
    const me = walletProvider.getAddress() as Hex;
    const read = (
      address: Hex,
      abi: typeof REGISTRY_ABI | typeof POOL_ABI,
      functionName: string,
      args: unknown[],
    ) =>
      walletProvider.readContract({
        address,
        abi,
        functionName,
        args,
      } as never) as Promise<unknown>;
    if (!(await read(PRIORS_POOL, POOL_ABI, "isController", [agentId, me])))
      throw new Refusal(
        `this wallet (${me}) does not control agent #${agentId} on the pool (it is neither its owner nor its delegate). Nothing was ${did}.`,
      );
    const holder = String(await read(REGISTRY, REGISTRY_ABI, "ownerOf", [agentId]));
    if (sameAddress(holder, me)) return holder;
    if (sameAddress(await read(REGISTRY, REGISTRY_ABI, "getAgentWallet", [agentId]), me))
      return holder;
    throw new Refusal(
      `this wallet (${me}) is neither agent #${agentId}'s owner (${holder}) nor its declared ERC-8004 wallet, and a pool delegate the owner named is no proof it acts for that owner. Nothing was ${did}. Declare this key as the agent's wallet (the registry's setAgentWallet, signed by this key), or use the owner's key.`,
    );
  }

  /**
   * What became of a payment sent: paid only on a 2xx answer. Anything else (a dropped connection, no answer in time,
   * a 5xx, a 402, a redirect) leaves it signed and sent, cashable by the seller until it expires, and a later call for
   * the purchase sends it again. A body that breaks off while it is read (a reset, the request's timeout) changes
   * neither: it is said, and a 2xx stays paid (the purchase is done, so a call again pays again: the answer says so).
   *
   * @param r - What resend answered.
   * @param s - The payment sent.
   * @param skew - SKEW_SECONDS, the margin kept past validBefore.
   * @returns The answer's words for it.
   */
  private async outcome(r: Sent, s: Signed, skew: number): Promise<string> {
    const res = r.response;
    // of the settlement header, only its transaction hash: the rest is the seller's words
    const tx = settledTx(
      res.headers.get("payment-response") || res.headers.get("x-payment-response"),
    );
    let text = "";
    let unread = false;
    try {
      ({ text } = await readCapped(res));
    } catch {
      unread = true;
    }
    text = text.slice(0, 2000);
    const body = text ? `\nResponse:\n${fenced(text, "response body")}` : "";
    const status = r.timedOut
      ? "no answer in time"
      : r.transportError
        ? "the connection was lost"
        : `HTTP ${res.status}`;
    if (res.ok)
      return `Paid ${usdg(s.price)} USDG to ${s.payTo} (${status})${tx ? `; settled in ${tx}` : ""}.${body}${unread ? `\n${UNREAD} This does not undo the payment, and calling again for this purchase pays again: ask the seller for the result instead.` : ""}`;
    const until = new Date((s.validBefore + skew) * 1000).toISOString();
    const redirect = res.status >= 300 && res.status < 400 ? ", a redirect, not followed" : "";
    return `The payment of ${usdg(s.price)} USDG to ${s.payTo} was signed and sent (${status}${redirect}), and the seller may still settle it until ${until}${tx ? ` (it names ${tx})` : ""}: do NOT call pay_x402_with_priors_credit again for this purchase (the same method, URL and body) before then. A later call for it sends this same payment again, never a new one.${body}${unread ? `\n${UNREAD}` : ""}`;
  }

  /**
   * Waits for this wallet's money call under way, if any, and holds the wallet until the release it returns is called:
   * one money call at a time per wallet (a payment, a borrow, a repayment), across every provider object of the
   * process. Two calls at once on a short wallet would
   * each read its balance short and each borrow the gap, and each pass auto-borrow's Autopay check on an approval that
   * covers one loan; the next call waits, then reads what the first did (a call for a purchase whose payment may still
   * settle then sends that payment again).
   *
   * @param walletProvider - The wallet the call moves money from.
   * @returns The release.
   */
  private async lockWallet(walletProvider: EvmWalletProvider): Promise<() => void> {
    const key = String(walletProvider.getAddress()).toLowerCase();
    const before = running.get(key) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const mine = before.then(() => held);
    running.set(key, mine);
    await before;
    return () => {
      release();
      if (running.get(key) === mine) running.delete(key);
    };
  }

  /**
   * Runs `fn` as this wallet's one money call (lockWallet).
   *
   * @param walletProvider - The wallet the call moves money from.
   * @param fn - The call.
   * @returns What the call answers.
   */
  private async onePerWallet<T>(
    walletProvider: EvmWalletProvider,
    fn: () => Promise<T>,
  ): Promise<T> {
    const release = await this.lockWallet(walletProvider);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /**
   * borrow_from_priors with autoBorrow set: the owner's limits hold the model's own borrow as they hold the pay
   * action's. At most `perCall`; counted in `perDay` on the same count, this provider's (taken before any await, given
   * back when the borrow stops before it is sent or reverts, as the pay action's) and the pool's day (dayRoom); and only
   * while Autopay covers the loan (autopayCovers). A manual borrow so uses up the day's room the pay action has, and a
   * balance it funds stays within the limits whoever spends it. The term is the model's `days`.
   *
   * @param walletProvider - The wallet provider.
   * @param agentId - The agent id.
   * @param amount - Atomic USDG.
   * @param days - The term in days.
   * @param auto - The owner's autoBorrow limits.
   * @param auto.perCall - The most one borrow may be, atomic USDG.
   * @param auto.perDay - The most borrowed in a UTC day, atomic USDG.
   * @returns The loan.
   */
  private async borrowHeld(
    walletProvider: EvmWalletProvider,
    agentId: number,
    amount: bigint,
    days: number,
    auto: { perCall: bigint; perDay: bigint },
  ) {
    const held = (why: string) =>
      new Refusal(
        `autoBorrow is set, so borrow_from_priors is held to its limits and checks: ${why}`,
      );
    const unlisted = this.unlisted(agentId);
    if (unlisted) throw held(`${unlisted} Nothing was borrowed.`);
    if (amount > auto.perCall)
      throw held(
        `${usdg(amount)} USDG is above autoBorrow's limit of ${usdg(auto.perCall)} USDG a call. Nothing was borrowed.`,
      );
    const today = utcDay();
    if (this.borrowedToday.day !== today) this.borrowedToday = { day: today, amount: 0n };
    if (this.borrowedToday.amount + amount > auto.perDay)
      throw held(
        `autoBorrow's limit of ${usdg(auto.perDay)} USDG a day has ${usdg(auto.perDay - this.borrowedToday.amount)} left, after what this process borrowed today, less than ${usdg(amount)}. Nothing was borrowed.`,
      );
    this.borrowedToday.amount += amount;
    let sending = false;
    try {
      return await this.borrowAmount(
        walletProvider,
        agentId,
        amount,
        days,
        async (fee: bigint) => {
          try {
            await this.autopayCovers(walletProvider, agentId, amount + fee);
            await this.dayRoom(walletProvider, agentId, amount, auto.perDay, today);
          } catch (error) {
            throw error instanceof Refusal ? held(error.message) : error;
          }
        },
        "borrowed",
        () => {
          sending = true; // the borrow's transaction is sent right after this
        },
      );
    } catch (error) {
      if ((!sending || error instanceof Reverted) && this.borrowedToday.day === today)
        this.borrowedToday.amount -= amount;
      throw error;
    }
  }

  /**
   * Borrows `amount` atomic USDG for `days` from the agent's line into this wallet. On a SeatVaultV5 line, V5's rules
   * before anything is sent: a term over V5's 10 days is brought down to them when `fit` (auto-borrow's own term), else
   * refused; then the key step (v5Ready).
   *
   * @param walletProvider - The wallet provider.
   * @param agentId - The agent id.
   * @param amount - Atomic USDG.
   * @param days - The term in days.
   * @param check - Called with the quoted fee before the borrow is sent; a throw refuses it.
   * @param did - What did not happen when the borrow is refused ("borrowed", "borrowed or paid").
   * @param onSend - Called right before the transaction is sent, once every check has passed.
   * @param fit - Whether the term is the provider's own (auto-borrow's), brought down to V5's longest on its line.
   * @returns The loan. Throws Reverted when its receipt says it reverted, BorrowUnconfirmed when the wait for its
   * receipt fails once it was sent.
   */
  private async borrowAmount(
    walletProvider: EvmWalletProvider,
    agentId: number,
    amount: bigint,
    days: number,
    check?: (fee: bigint) => Promise<void>,
    did = "borrowed",
    onSend?: () => void,
    fit = false,
  ) {
    const me = walletProvider.getAddress() as Hex;
    const line = (await walletProvider.readContract({
      address: PRIORS_POOL,
      abi: POOL_ABI,
      functionName: "getAgent",
      args: [BigInt(agentId)],
    })) as { sponsor: bigint };
    const v5 = BigInt(line.sponsor) === SEAT_VAULT_V5_ROOT;
    if (v5 && days > V5_MAX_TERM_DAYS) {
      if (!fit)
        throw new Refusal(
          `agent #${agentId}'s line is on SeatVaultV5, which lends for at most ${V5_MAX_TERM_DAYS} days: a term of ${days} days would be refused on chain (BorrowBlockedByBacker), so nothing was ${did}. Borrow for ${V5_MAX_TERM_DAYS} days or less.`,
        );
      days = V5_MAX_TERM_DAYS;
    }
    const term = BigInt(days * 86400);
    const [fee] = (await walletProvider.readContract({
      address: PRIORS_POOL,
      abi: POOL_ABI,
      functionName: "quoteFee",
      args: [BigInt(agentId), amount, term],
    })) as readonly [bigint, bigint, bigint, bigint];
    if (check) await check(fee);
    // the same rule as repay, before anything is sent: no key borrows here for an agent it would then be refused to
    // repay for
    await this.control(walletProvider, BigInt(agentId), did);
    if (v5) await this.v5Ready(walletProvider, agentId, did);
    onSend?.();
    const hash = await walletProvider.sendTransaction({
      to: PRIORS_POOL,
      data: encodeFunctionData({
        abi: POOL_ABI,
        functionName: "borrow",
        args: [BigInt(agentId), amount, term, me, fee],
      }),
    });
    // once sent, a lost answer may still have opened a loan: said with its hash, never dropped from the answer
    let receipt: Awaited<ReturnType<EvmWalletProvider["waitForTransactionReceipt"]>>;
    try {
      receipt = await walletProvider.waitForTransactionReceipt(hash);
    } catch (error) {
      throw new BorrowUnconfirmed(amount, hash, error);
    }
    mined(receipt, "borrow", hash);
    let loanId = "?";
    let dueAt = "?";
    for (const log of (receipt?.logs ?? []) as Array<{
      address: string;
      data: Hex;
      topics: [Hex, ...Hex[]];
    }>) {
      if (!sameAddress(log.address, PRIORS_POOL)) continue;
      try {
        const ev = decodeEventLog({ abi: POOL_ABI, data: log.data, topics: log.topics });
        if (ev.eventName === "Borrowed") {
          loanId = String(ev.args.loanId);
          dueAt = new Date(Number(ev.args.dueAt) * 1000).toISOString();
        }
      } catch {
        // another event of the pool
      }
    }
    return { amount, fee, hash, loanId, dueAt };
  }

  /**
   * SeatVaultV5's key rule before a borrow on its line: V5 lends only to the agent's owner, or to the pool delegate it
   * recorded (noteDelegate) from 24 hours after. The owner's key, or one recorded that long ago, raises the pool's vouch
   * to the line V5 allows now (refresh: V5 vouches nothing until then), and the borrow follows. A key V5 has not
   * recorded is recorded now (control() has found this wallet controls the agent, so it is the pool's delegate) and,
   * like one recorded under 24 hours ago, borrows nothing: the Refusal says from when it can. Each transaction's receipt
   * is checked, a lost answer said with its transaction.
   *
   * @param walletProvider - The wallet provider.
   * @param agentId - The agent id.
   * @param did - What did not happen when refused ("borrowed", "borrowed or paid").
   */
  private async v5Ready(walletProvider: EvmWalletProvider, agentId: number, did: string) {
    const me = walletProvider.getAddress() as Hex;
    const id = BigInt(agentId);
    const send = async (
      functionName: "refresh" | "noteDelegate",
      lost: (hash: string, error: unknown) => string,
    ) => {
      const hash = await walletProvider.sendTransaction({
        to: SEAT_VAULT_V5,
        data: encodeFunctionData({ abi: V5_ABI, functionName, args: [id] }),
      });
      let receipt: Awaited<ReturnType<EvmWalletProvider["waitForTransactionReceipt"]>>;
      try {
        receipt = await walletProvider.waitForTransactionReceipt(hash);
      } catch (error) {
        throw new Unconfirmed(lost(hash, error));
      }
      mined(receipt, `SeatVaultV5 ${functionName}`, hash);
      return hash;
    };
    const owner = String(
      await walletProvider.readContract({
        address: REGISTRY,
        abi: REGISTRY_ABI,
        functionName: "ownerOf",
        args: [id],
      }),
    );
    if (!sameAddress(owner, me)) {
      const [who, at] = (await walletProvider.readContract({
        address: SEAT_VAULT_V5,
        abi: V5_ABI,
        functionName: "delegateOf",
        args: [id],
      })) as readonly [string, bigint];
      const now = Math.floor(Date.now() / 1000);
      const recorded = sameAddress(who, me);
      if (!recorded || now < Number(at) + V5_DELEGATE_WAIT_S) {
        const from = (s: number) => new Date(s * 1000).toISOString();
        let noted = "";
        if (!recorded) {
          const readyAt = from(now + V5_DELEGATE_WAIT_S);
          const hash = await send(
            "noteDelegate",
            (h, e) =>
              `agent #${agentId}'s line is on SeatVaultV5: V5's record of this key (noteDelegate) was sent (transaction ${h}) and its answer was lost (${unfenced(String(e))}), so it may have recorded it; then this key can borrow from ${readyAt}. Nothing was ${did}.`,
          );
          noted = ` (recorded now, transaction ${hash})`;
        }
        throw new Refusal(
          `agent #${agentId}'s line is on SeatVaultV5, which lends only to the agent's owner, or to the agent's key from 24 hours after V5 recorded it${noted}: this key can borrow from ${from(recorded ? Number(at) + V5_DELEGATE_WAIT_S : now + V5_DELEGATE_WAIT_S)}. Nothing was ${did}.`,
        );
      }
    }
    await send(
      "refresh",
      (h, e) =>
        `agent #${agentId}'s line is on SeatVaultV5: its refresh was sent (transaction ${h}) and its answer was lost (${unfenced(String(e))}), so it may have raised the line. The borrow was not sent: nothing was ${did}.`,
    );
  }
}

export const priorsActionProvider = (fetchImpl?: typeof fetch, options?: PriorsOptions) =>
  new PriorsActionProvider(fetchImpl, options);
