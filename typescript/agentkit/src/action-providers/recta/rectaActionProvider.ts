import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { EvmWalletProvider } from "../../wallet-providers";
import { sanitizeOnchainMetadata } from "../../utils";
import { RectaCompareRouteSchema, RectaCorridorSchema } from "./schemas";
import {
  RECTA_API_URL,
  RECTA_ASSETS,
  RECTA_BASELINE_PROVIDERS,
  RECTA_COMPARED_ROUTES,
  RECTA_COMPARE_TIMEOUT_MS,
  RECTA_DESTINATION_NETWORKS,
  RECTA_FEE_BPS,
  RECTA_MAX_RESPONSE_BYTES,
  RECTA_NETWORK_BY_CHAIN_ID,
  RECTA_READ_TIMEOUT_MS,
  RECTA_REFUSAL_CODES,
  RECTA_UNVERIFIED_REASONS,
} from "./constants";

type Json = Record<string, unknown>;
type Corridor = Record<
  "source_network" | "source_asset" | "destination_network" | "destination_asset",
  string
>;

/** A reply from Recta's API, parsed as a JSON object. */
interface RectaReply {
  readonly ok: boolean;
  readonly status: number;
  readonly json: Json;
}

const MAX_ERROR_LENGTH = 300;
const MAX_LIST_LENGTH = 50;
/** How long a decided trial answer holds, as in Recta's API contract. */
const TRIAL_VALID_FOR_SECONDS = 60;
const MAX_RETRY_AFTER_SECONDS = 86_400;
/**
 * Allowance for a difference between this machine's clock and Recta's. It only keeps a correct answer from being
 * refused when the clocks disagree; it does not make an answer hold longer than its 60 seconds.
 */
const CLOCK_SKEW_SECONDS = 300;
/** The trial answer's fields that only a saving carries. */
const SAVING_FIELDS = [
  "saving_usdc_atomic",
  "saving_usdc",
  "recta_fee_usdc_atomic",
  "recta_fee_usdc",
  "you_keep_usdc",
  "route",
] as const;
const FIELD =
  /^(schema|source_network|source_asset|destination_network|destination_asset|amount|sender|recipient|baseline_provider|constraints\.(guarantee_class|latency_class|destination_execution)|execution_authority\.(headroom|source_max_fee_per_gas_wei|source_max_priority_fee_per_gas_wei))$/;
const ADDRESS = /^0x[a-fA-F0-9]{40}$/;
const DIGITS = /^\d{1,30}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const DESTINATIONS: ReadonlySet<string> = new Set(RECTA_DESTINATION_NETWORKS);
const ASSETS: ReadonlySet<string> = new Set(RECTA_ASSETS);
const COMPARED_ROUTES: ReadonlySet<string> = new Set(RECTA_COMPARED_ROUTES);
const BASELINES: ReadonlySet<string> = new Set(RECTA_BASELINE_PROVIDERS);
const NOT_COVERED_REASONS: ReadonlySet<string> = new Set([
  "SAME_CHAIN_NOT_SUPPORTED",
  "CORRIDOR_NOT_COVERED",
]);
const REFUSAL_CODES: ReadonlySet<string> = new Set(RECTA_REFUSAL_CODES);
const UNVERIFIED_REASONS: ReadonlySet<string> = new Set(RECTA_UNVERIFIED_REASONS);
const UNVERIFIED_AXES: ReadonlySet<string> = new Set(["INSUFFICIENT_DATA", "ABSTAIN"]);
const TRIAL_OUTCOMES: ReadonlySet<string> = new Set([
  "SAVING_FOUND",
  "NO_SAVING",
  "NOT_PROVEN",
  "NO_SAVING_EXPECTED",
]);
/** On BNB Chain the only USDC and USDT are Binance-Peg, and Recta names them so. */
const BNB_CHAIN_ASSET: Readonly<Record<string, string>> = {
  USDC: "USDC_BINANCE_PEG",
  USDT: "USDT_BINANCE_PEG",
};
/** Fixed text for the refusals an agent can act on; no free text from the API reaches the model. */
const REFUSAL_HINTS: Readonly<Record<string, string>> = {
  TRIAL_LIMIT_REACHED:
    "Free comparisons are limited to 3 a day per IP address. Try again tomorrow.",
  TRIAL_BUSY: "Recta is busy with another request. Try again after retry_after_seconds.",
  RATE_LIMITED: "Too many requests. Try again in a minute.",
};

/** An error raised by this provider, whose message is written here and safe to show the model. */
class RectaError extends Error {
  /**
   * Creates the error.
   *
   * @param message - A message written by this provider.
   */
  constructor(message: string) {
    super(message);
    this.name = "RectaError";
  }
}

/**
 * RectaActionProvider gives an agent a free second opinion on a cross-chain stablecoin transfer before it sends it:
 * whether Recta can prove a cheaper route than the one the agent would use, at the same chain state.
 *
 * It only reads: it never signs and never sends a transaction, and it needs no API key. Recta's answers are treated
 * as untrusted: each action returns only an allowlist of typed fields, each checked against a closed set taken from
 * Recta's API contract or a strict pattern. Codes outside the contract are reported as UNKNOWN, contradictory answers
 * are refused, and every text the model sees is written here. The answer is checked against the request as far as the
 * contract allows: the corridor for the two reads; for the comparison, the declared route, the free-trial flags and
 * the API's own notes on how it read the request (the trial answer does not repeat the amount or the corridor).
 */
export class RectaActionProvider extends ActionProvider<EvmWalletProvider> {
  /**
   * Constructor for the RectaActionProvider.
   */
  constructor() {
    super("recta", []);
  }

  /**
   * Checks whether Recta covers a corridor from the wallet's network, and which routes it compares.
   *
   * @param walletProvider - The wallet provider, whose network is the source.
   * @param args - The destination network and asset.
   * @returns Recta's coverage answer as JSON, or an error message.
   */
  @CreateAction({
    name: "check_route_coverage",
    description: `
This tool checks whether Recta covers a cross-chain stablecoin transfer from the wallet's current network, and which
routes (bridges) it compares. Free, unsigned, and it moves nothing.

Use it before compare_bridge_route. The answer lists the routes the agent can declare as its baseline
(declarable_baselines). It never reveals a route, quote or saving.
`,
    schema: RectaCorridorSchema,
  })
  async checkRouteCoverage(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof RectaCorridorSchema>,
  ): Promise<string> {
    try {
      const corridor = this.corridorOf(walletProvider, parsed(RectaCorridorSchema, args));
      const reply = await this.fetchJson(
        `/v1/golden-corridor/fit?${new URLSearchParams(corridor)}`,
        RECTA_READ_TIMEOUT_MS,
      );
      if (!reply.ok) return JSON.stringify(refusalOf(reply));
      const body = reply.json;
      checkCorridor(body.corridor, corridor);
      if (typeof body.covered !== "boolean") throw new RectaError("Recta's answer has no coverage");
      const covered = body.covered;
      return JSON.stringify({
        covered,
        corridor,
        ...(covered
          ? {
              providers_compared:
                listOf(body.providers_compared, v => oneOf(v, COMPARED_ROUTES)) ?? [],
              declarable_baselines: listOf(body.declarable_baselines, declarableOf) ?? [],
            }
          : {
              ...optional("reason", oneOf(body.reason, NOT_COVERED_REASONS)),
              covered_from_same_origin: listOf(body.covered_from_same_origin, destinationOf) ?? [],
            }),
      });
    } catch (error) {
      return `Error reading Recta: ${errorText(error)}`;
    }
  }

  /**
   * Shows how often Recta's recorded decisions found a saving on a corridor.
   *
   * @param walletProvider - The wallet provider, whose network is the source.
   * @param args - The destination network and asset.
   * @returns Recta's saving odds as JSON, or an error message.
   */
  @CreateAction({
    name: "get_route_saving_odds",
    description: `
This tool shows how often Recta has found a cheaper route on a corridor that starts on the wallet's current network, by
amount range. It is a past frequency from Recta's own recorded decisions, not a quote or a promise. Free and unsigned.
`,
    schema: RectaCorridorSchema,
  })
  async getRouteSavingOdds(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof RectaCorridorSchema>,
  ): Promise<string> {
    try {
      const corridor = this.corridorOf(walletProvider, parsed(RectaCorridorSchema, args));
      const reply = await this.fetchJson(
        `/v1/golden-corridor/saving-odds?${new URLSearchParams(corridor)}`,
        RECTA_READ_TIMEOUT_MS,
      );
      if (!reply.ok) return JSON.stringify(refusalOf(reply));
      const body = reply.json;
      checkCorridor(body.corridor, corridor);
      if (typeof body.covered !== "boolean") throw new RectaError("Recta's answer has no coverage");
      const total = objectOf(body.total);
      const decisions = countOf(total?.decisions);
      const withSaving = countOf(total?.with_saving);
      const rows = (Array.isArray(body.rows) ? body.rows : []).map(oddsRowOf);
      const sum = rows.reduce((a, row) => ({ d: a.d + row.decisions, w: a.w + row.with_saving }), {
        d: 0,
        w: 0,
      });
      // The total is the sum of the rows, and a corridor that is not covered has no decisions.
      if (
        decisions === undefined ||
        withSaving === undefined ||
        withSaving > decisions ||
        sum.d !== decisions ||
        sum.w !== withSaving ||
        (!body.covered && (decisions !== 0 || rows.length !== 0))
      ) {
        throw new RectaError("Recta's answer has no consistent totals");
      }
      return JSON.stringify({
        covered: body.covered,
        corridor,
        total: { decisions, with_saving: withSaving },
        rows,
      });
    } catch (error) {
      return `Error reading Recta: ${errorText(error)}`;
    }
  }

  /**
   * Asks Recta whether a cheaper route than the agent's own can be proven for a planned transfer.
   *
   * @param walletProvider - The wallet provider, whose network is the source and whose address is the sender.
   * @param given - The planned transfer and the route the agent would use without Recta.
   * @returns Recta's trial answer as JSON, or an error message.
   */
  @CreateAction({
    name: "compare_bridge_route",
    description: `
This tool asks Recta, before a cross-chain stablecoin transfer from the wallet's current network, whether it can prove
a cheaper route than the one the agent would use (baselineProvider), at the same chain state. Free and unsigned: it is
not a commercial evaluation, and it moves nothing.

It takes the following inputs:
- destinationNetwork: Recta's name for the destination network (e.g. 'arbitrum', 'base', 'ethereum')
- asset: the stablecoin, or null for USDC
- amount: the amount in whole units (e.g. '6000')
- baselineProvider: the route the agent would actually use without Recta (e.g. 'stargate_v2', 'across', 'lifi')
- recipient: who receives the funds, or null for the wallet address

The answer says whether a saving was found and its lower bound in USDC. Recta's fee is exactly 5% of the saving
verified on chain after the agent executes Recta's route; nothing without a saving, and the agent keeps its own route.
It names no route; to get and execute one, the agent signs a request with @recta/client or the @recta/mcp server.
Limited to 3 calls a day per IP address.
`,
    schema: RectaCompareRouteSchema,
  })
  async compareBridgeRoute(
    walletProvider: EvmWalletProvider,
    given: z.infer<typeof RectaCompareRouteSchema>,
  ): Promise<string> {
    try {
      const args = parsed(RectaCompareRouteSchema, given);
      const corridor = this.corridorOf(walletProvider, args);
      const sender = walletProvider.getAddress();
      if (!ADDRESS.test(sender)) throw new RectaError("the wallet address is not an EVM address");
      let fees: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint };
      try {
        fees = await walletProvider.getPublicClient().estimateFeesPerGas();
      } catch {
        throw new RectaError("the wallet could not read the source chain's gas fees");
      }

      // Built here from the agent's own arguments and wallet only: nothing Recta returns can change what is asked.
      const request = {
        schema: "RECTA_COMMERCIAL_ECONOMIC_REQUEST_V1",
        ...corridor,
        amount: args.amount,
        constraints: {
          guarantee_class: "ANY",
          latency_class: "ANY",
          destination_execution: "NONE",
        },
        sender,
        recipient: args.recipient ?? sender,
        baseline_provider: args.baselineProvider,
        execution_authority: {
          headroom: "0.2",
          source_max_fee_per_gas_wei: fees.maxFeePerGas.toString(),
          source_max_priority_fee_per_gas_wei: fees.maxPriorityFeePerGas.toString(),
        },
      };

      const reply = await this.fetchJson(
        "/v1/golden-corridor/trial-evaluation",
        RECTA_COMPARE_TIMEOUT_MS,
        JSON.stringify(request),
      );
      if (!reply.ok) return JSON.stringify(refusalOf(reply));
      return JSON.stringify(
        trialAnswerOf(reply.json, args.baselineProvider, args.amount, corridor),
      );
    } catch (error) {
      return `Error comparing the route with Recta: ${errorText(error)}`;
    }
  }

  /**
   * Recta routes start on EVM networks it serves.
   *
   * @param network - The network to check.
   * @returns True if a Recta route can start on the network.
   */
  supportsNetwork = (network: Network): boolean =>
    network.protocolFamily === "evm" &&
    network.chainId !== undefined &&
    hasOwn(RECTA_NETWORK_BY_CHAIN_ID, network.chainId);

  /**
   * The corridor the agent asked about, from the wallet's network.
   *
   * @param walletProvider - The wallet provider, whose network is the source.
   * @param args - The destination network and asset.
   * @param args.destinationNetwork - Recta's name for the destination network.
   * @param args.asset - The stablecoin on both sides.
   * @returns The corridor in Recta's parameter names.
   */
  private corridorOf(
    walletProvider: EvmWalletProvider,
    args: { destinationNetwork: string; asset: string },
  ): Corridor {
    const chainId = walletProvider.getNetwork().chainId;
    const sourceNetwork =
      chainId !== undefined && hasOwn(RECTA_NETWORK_BY_CHAIN_ID, chainId)
        ? RECTA_NETWORK_BY_CHAIN_ID[chainId]
        : undefined;
    if (sourceNetwork === undefined)
      throw new RectaError("Recta routes cannot start on the wallet's network");
    return {
      source_network: sourceNetwork,
      source_asset: args.asset,
      destination_network: args.destinationNetwork,
      destination_asset: args.asset,
    };
  }

  /**
   * Calls Recta's API: no redirects, a timeout, and a cap on the answer's size.
   *
   * @param path - The path under the API origin.
   * @param timeoutMs - How long the call may take.
   * @param body - A JSON body to POST; a GET without it.
   * @returns The HTTP outcome and the parsed JSON object.
   */
  private async fetchJson(path: string, timeoutMs: number, body?: string): Promise<RectaReply> {
    const response = await fetch(`${RECTA_API_URL}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body }),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await readCapped(response, RECTA_MAX_RESPONSE_BYTES);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new RectaError(`Recta answered HTTP ${response.status} without a JSON body`);
    }
    const json = objectOf(parsed);
    if (json === undefined)
      throw new RectaError(`Recta answered HTTP ${response.status} without a JSON object`);
    return { ok: response.ok, status: response.status, json };
  }
}

/**
 * The action's arguments checked against its schema again, since an action can also be invoked without it.
 *
 * @param schema - The action's schema.
 * @param args - The arguments.
 * @returns The parsed arguments.
 */
function parsed<T extends z.ZodTypeAny>(schema: T, args: unknown): z.infer<T> {
  const result = schema.safeParse(args);
  if (!result.success) throw new RectaError("the arguments do not match the action's schema");
  return result.data;
}

/**
 * Reads a response body up to a size cap, without buffering more than the cap.
 *
 * @param response - The response.
 * @param maxBytes - The largest body accepted.
 * @returns The body as text.
 */
async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const tooLarge = () => new RectaError(`Recta's answer is larger than ${maxBytes} bytes`);
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * The allowlisted fields of a trial evaluation, checked against the request.
 *
 * @param body - Recta's answer.
 * @param baselineProvider - The route the agent declared.
 * @param amount - The amount the agent asked about, in whole units.
 * @param corridor - The corridor the agent asked about.
 * @returns The typed answer for the agent.
 */
function trialAnswerOf(
  body: Json,
  baselineProvider: string,
  amount: string,
  corridor: Corridor,
): Json {
  // The trial contract: a free, unbilled, unstored answer. Anything else is a contradiction and is not passed on.
  if (
    body.schema !== "RECTA_TRIAL_EVALUATION_V1" ||
    body.status !== "TRIAL" ||
    body.billable !== false ||
    body.durable !== false ||
    hasOwn(body, "reason_code")
  ) {
    throw new RectaError("Recta's answer is not a free trial evaluation");
  }
  const outcome = oneOf(body.outcome, TRIAL_OUTCOMES);
  if (outcome === undefined) throw new RectaError("Recta's answer has no known outcome");
  if (body.baseline_provider !== baselineProvider) {
    throw new RectaError("Recta's answer is for another route than the one declared");
  }
  checkReadAsSent(body, corridor);
  // Figures and the withheld route come only with a saving, and the unproven reason only with NOT_PROVEN.
  const saves = outcome === "SAVING_FOUND";
  if (
    SAVING_FIELDS.some(field => hasOwn(body, field) !== saves) ||
    (saves && body.route !== "withheld") ||
    (hasOwn(body, "unverified") && outcome !== "NOT_PROVEN")
  ) {
    throw new RectaError("Recta's answer contradicts its outcome");
  }
  const common = {
    outcome,
    baseline_provider: baselineProvider,
    billable: false,
    ...(outcome === "NO_SAVING_EXPECTED" ? {} : decisionTimeOf(body)),
  };
  if (saves) {
    const saving = atomicOf(body.saving_usdc_atomic);
    const fee = atomicOf(body.recta_fee_usdc_atomic);
    if (saving === undefined || fee === undefined || saving <= 0n) {
      throw new RectaError("Recta's answer has no valid saving");
    }
    // A saving cannot exceed the amount moved (stablecoins, 6 decimals).
    if (saving > atomicAmountOf(amount))
      throw new RectaError("Recta's saving exceeds the amount moved");
    // Recta's fee is exactly 5 % of the saving: an answer that says otherwise is not passed on.
    if (fee !== (saving * RECTA_FEE_BPS) / 10_000n) {
      throw new RectaError("Recta's fee in the answer is not 5 % of its saving");
    }
    return {
      ...common,
      saving_usdc: usdcOf(saving),
      recta_fee_usdc: usdcOf(fee),
      you_keep_usdc: usdcOf(saving - fee),
      route: "withheld",
      note: "The saving is a lower bound over the declared route. Recta's fee is 5 % of the saving verified on chain after the agent executes Recta's route, nothing if none. Getting the route is a separate step, signed with @recta/client or @recta/mcp; this action does not take it.",
    };
  }
  if (outcome === "NOT_PROVEN") {
    const unverified = objectOf(body.unverified);
    return {
      ...common,
      ...optional(
        "unverified",
        unverified === undefined
          ? undefined
          : {
              reason: oneOf(unverified.reason, UNVERIFIED_REASONS) ?? null,
              axis: oneOf(unverified.axis, UNVERIFIED_AXES) ?? null,
            },
      ),
      note: "Recta could not prove a saving or its absence at this chain state; no saving is claimed and nothing is owed.",
    };
  }
  return {
    ...common,
    note: "Recta found no saving to prove over the declared route: keep your own route; nothing is owed.",
  };
}

/**
 * One row of the saving odds, checked. A row whose counts, range or times cannot hold together is a contradiction, and
 * the whole answer is refused.
 *
 * @param value - The row as received.
 * @returns The row for the agent.
 */
function oddsRowOf(value: unknown): Json & { decisions: number; with_saving: number } {
  const row = objectOf(value);
  const range = objectOf(row?.amount_range);
  const from = matchOf(range?.from, DIGITS);
  const to = matchOf(range?.to, DIGITS);
  const decisions = countOf(row?.decisions);
  const withSaving = countOf(row?.with_saving);
  const first = timeOf(row?.first_decided_at);
  const last = timeOf(row?.last_decided_at);
  if (
    !from ||
    !to ||
    decisions === undefined ||
    withSaving === undefined ||
    withSaving > decisions ||
    BigInt(from) > BigInt(to) ||
    first === undefined ||
    last === undefined ||
    Date.parse(first) > Date.parse(last)
  ) {
    throw new RectaError("Recta's answer has no consistent totals");
  }
  return {
    amount_range: { from, to },
    decisions,
    with_saving: withSaving,
    first_decided_at: first,
    last_decided_at: last,
  };
}

/**
 * When a decided trial answer was observed and how long it holds. Recta always sends both with a decision, and the
 * answer holds for exactly 60 seconds; an answer without them, with another validity, with an impossible time,
 * observed in the future or already expired is refused. The expiry is read with this machine's clock, allowing
 * CLOCK_SKEW_SECONDS for clock differences: this refuses answers that are clearly stale, but it cannot prove that an
 * answer is still within its 60 seconds.
 *
 * @param body - The trial answer.
 * @returns The two fields, checked.
 */
function decisionTimeOf(body: Record<string, unknown>): {
  observed_at: string;
  valid_for_seconds: number;
} {
  const observedAt = timeOf(body.observed_at);
  const validFor = body.valid_for_seconds;
  if (observedAt === undefined || validFor !== TRIAL_VALID_FOR_SECONDS) {
    throw new RectaError("Recta's answer has no valid decision time");
  }
  const observedMs = Date.parse(observedAt);
  const skewMs = CLOCK_SKEW_SECONDS * 1000;
  if (observedMs > Date.now() + skewMs) {
    throw new RectaError("Recta's answer has no valid decision time");
  }
  if (observedMs + validFor * 1000 + skewMs < Date.now()) {
    throw new RectaError("Recta's answer has already expired");
  }
  return { observed_at: observedAt, valid_for_seconds: validFor };
}

/**
 * The allowlisted fields of a refusal (any non-2xx answer). Its free-text message is left out.
 *
 * @param reply - Recta's reply.
 * @returns The typed refusal for the agent.
 */
function refusalOf(reply: RectaReply): Json {
  const body = reply.json;
  const reasonCode = oneOf(body.reason_code, REFUSAL_CODES) ?? "UNKNOWN";
  return {
    status: "REFUSED",
    http_status: reply.status,
    reason_code: reasonCode,
    ...optional("field", matchOf(body.field, FIELD)),
    ...optional("retryable", typeof body.retryable === "boolean" ? body.retryable : undefined),
    ...optional(
      "retry_after_seconds",
      boundedCountOf(body.retry_after_seconds, MAX_RETRY_AFTER_SECONDS),
    ),
    ...optional("hint", hasOwn(REFUSAL_HINTS, reasonCode) ? REFUSAL_HINTS[reasonCode] : undefined),
  };
}

/**
 * Checks that an answer is for the corridor asked. Recta names plain USDC and USDT on BNB Chain by their Binance-Peg
 * keys; any other difference is refused.
 *
 * @param value - The answer's corridor.
 * @param asked - The corridor asked.
 */
function checkCorridor(value: unknown, asked: Corridor): void {
  const c = objectOf(value);
  const sameAsset = (side: "source" | "destination") => {
    const got = c?.[`${side}_asset`];
    const want = asked[`${side}_asset`];
    return (
      got === want ||
      (asked[`${side}_network`] === "bnb_chain" &&
        hasOwn(BNB_CHAIN_ASSET, want) &&
        got === BNB_CHAIN_ASSET[want])
    );
  };
  if (
    c?.source_network !== asked.source_network ||
    c?.destination_network !== asked.destination_network ||
    !sameAsset("source") ||
    !sameAsset("destination")
  ) {
    throw new RectaError("Recta's answer is for another corridor than the one asked");
  }
}

/**
 * Checks that Recta read the trial request as it was sent. The trial answer does not echo the amount or the corridor,
 * but it says when it read the body differently; for a request built here it only ever renames plain USDC or USDT on
 * BNB Chain to its Binance-Peg key. Any other note about the request is a contradiction.
 *
 * @param body - Recta's answer.
 * @param corridor - The corridor sent.
 */
function checkReadAsSent(body: Json, corridor: Corridor): void {
  const changed = ["schema_defaulted", "ignored_fields", "assumed", "amount_note"].some(key =>
    hasOwn(body, key),
  );
  const normalized = objectOf(body.normalized);
  const renamesOnlyBnbAssets =
    normalized === undefined
      ? !hasOwn(body, "normalized")
      : Array.isArray(normalized.fields) &&
        normalized.fields.every(v => {
          const f = objectOf(v);
          const side =
            f?.field === "source_asset"
              ? "source"
              : f?.field === "destination_asset"
                ? "destination"
                : undefined;
          if (side === undefined || corridor[`${side}_network`] !== "bnb_chain") return false;
          const asked = corridor[`${side}_asset`];
          return (
            f?.from === asked && hasOwn(BNB_CHAIN_ASSET, asked) && f?.to === BNB_CHAIN_ASSET[asked]
          );
        });
  if (changed || !renamesOnlyBnbAssets) {
    throw new RectaError("Recta's answer is for a request other than the one sent");
  }
}

/**
 * A valid UTC timestamp in ISO 8601 form, or undefined.
 *
 * @param value - The value.
 * @returns The timestamp, or undefined.
 */
function timeOf(value: unknown): string | undefined {
  const text = matchOf(value, ISO_TIME);
  if (text === undefined) return undefined;
  const ms = Date.parse(text);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === text.slice(0, 19)
    ? text
    : undefined;
}

/**
 * One declarable baseline this provider can send: a known route that needs nothing more.
 *
 * @param value - The raw entry.
 * @returns The typed entry, or undefined.
 */
function declarableOf(value: unknown): Json | undefined {
  const d = objectOf(value);
  const provider = oneOf(d?.baseline_provider, BASELINES);
  if (provider === undefined || d?.requires !== undefined) return undefined;
  return {
    baseline_provider: provider,
    ...optional("baseline_only", d?.baseline_only === true ? true : undefined),
  };
}

/**
 * One destination covered from the same origin that this provider can ask about.
 *
 * @param value - The raw entry.
 * @returns The typed entry, or undefined.
 */
function destinationOf(value: unknown): Json | undefined {
  const d = objectOf(value);
  const network = oneOf(d?.destination_network, DESTINATIONS);
  const asset = d?.destination_asset;
  if (network === undefined || typeof asset !== "string") return undefined;
  // Reported as the asset name this provider takes (USDC for USDC_BINANCE_PEG on BNB Chain).
  const plain =
    network === "bnb_chain"
      ? Object.keys(BNB_CHAIN_ASSET).find(key => BNB_CHAIN_ASSET[key] === asset)
      : undefined;
  const name = plain ?? (ASSETS.has(asset) ? asset : undefined);
  return name === undefined ? undefined : { destination_network: network, destination_asset: name };
}

/**
 * Whether a record has a key of its own (not one inherited from Object).
 *
 * @param record - The record.
 * @param key - The key.
 * @returns True if the key is the record's own.
 */
function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * A plain JSON object, or undefined.
 *
 * @param value - The value.
 * @returns The object, or undefined.
 */
function objectOf(value: unknown): Json | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : undefined;
}

/**
 * A capped list of the entries that pass a check, or undefined if the value is not a list.
 *
 * @param value - The value.
 * @param entryOf - Returns the typed entry, or undefined to drop it.
 * @returns The list, or undefined.
 */
function listOf<T>(value: unknown, entryOf: (v: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .slice(0, MAX_LIST_LENGTH)
    .map(entryOf)
    .filter((v): v is T => v !== undefined);
}

/**
 * A string from a closed set, or undefined.
 *
 * @param value - The value.
 * @param allowed - The allowed strings.
 * @returns The string, or undefined.
 */
function oneOf(value: unknown, allowed: ReadonlySet<string>): string | undefined {
  return typeof value === "string" && allowed.has(value) ? value : undefined;
}

/**
 * A string that matches a pattern, or undefined.
 *
 * @param value - The value.
 * @param pattern - The pattern.
 * @returns The string, or undefined.
 */
function matchOf(value: unknown, pattern: RegExp): string | undefined {
  return typeof value === "string" && pattern.test(value) ? value : undefined;
}

/**
 * A non-negative safe integer, or undefined.
 *
 * @param value - The value.
 * @returns The integer, or undefined.
 */
function countOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/**
 * A non-negative safe integer up to a bound, or undefined.
 *
 * @param value - The value.
 * @param max - The largest value accepted.
 * @returns The integer, or undefined.
 */
function boundedCountOf(value: unknown, max: number): number | undefined {
  const n = countOf(value);
  return n !== undefined && n <= max ? n : undefined;
}

/**
 * A USDC amount in atomic units (6 decimals), or undefined.
 *
 * @param value - The value, a base-10 integer string.
 * @returns The amount, or undefined.
 */
function atomicOf(value: unknown): bigint | undefined {
  return typeof value === "string" && DIGITS.test(value) ? BigInt(value) : undefined;
}

/**
 * A whole-unit amount (at most 6 decimals, as the schema allows) in atomic units.
 *
 * @param amount - The amount.
 * @returns The amount in atomic units.
 */
function atomicAmountOf(amount: string): bigint {
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
}

/**
 * USDC atomic units as a decimal string of whole units.
 *
 * @param atomic - The amount in atomic units.
 * @returns The decimal string.
 */
function usdcOf(atomic: bigint): string {
  const whole = atomic / 1_000_000n;
  const fraction = (atomic % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return fraction === "" ? whole.toString() : `${whole}.${fraction}`;
}

/**
 * A field to spread into an answer only when it has a value.
 *
 * @param key - The field name.
 * @param value - The value, or undefined to leave the field out.
 * @returns An object with the field, or an empty one.
 */
function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

/**
 * A description of an error for the model: this provider's own messages, or a fixed text for anything else, so no
 * text from a dependency, the transport or the wallet reaches the model.
 *
 * @param error - The error.
 * @returns The description.
 */
function errorText(error: unknown): string {
  if (error instanceof RectaError) return sanitizeOnchainMetadata(error.message, MAX_ERROR_LENGTH);
  const name =
    typeof error === "object" && error !== null ? (error as { name?: unknown }).name : undefined;
  if (name === "TimeoutError") return "Recta did not answer in time";
  return "Recta could not be reached";
}

export const rectaActionProvider = () => new RectaActionProvider();
