import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { EvmWalletProvider } from "../../wallet-providers";
import { sanitizeOnchainMetadata } from "../../utils";
import { RectaCompareRouteSchema, RectaCorridorSchema } from "./schemas";
import {
  RECTA_API_URL,
  RECTA_COMPARE_TIMEOUT_MS,
  RECTA_DESTINATION_NETWORKS,
  RECTA_FEE_BPS,
  RECTA_MAX_RESPONSE_BYTES,
  RECTA_NETWORK_BY_CHAIN_ID,
  RECTA_READ_TIMEOUT_MS,
} from "./constants";

type Json = Record<string, unknown>;

/** A reply from Recta's API, parsed as a JSON object. */
interface RectaReply {
  readonly ok: boolean;
  readonly status: number;
  readonly json: Json;
}

const MAX_MESSAGE_LENGTH = 300;
const MAX_LIST_LENGTH = 50;
const NAME = /^[a-z0-9_]{1,40}$/;
const CODE = /^[A-Za-z0-9_]{1,64}$/;
const FIELD = /^[a-z0-9_.]{1,80}$/;
const ADDRESS = /^0x[a-fA-F0-9]{40}$/;
const DIGITS = /^\d{1,30}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const DESTINATIONS: ReadonlySet<string> = new Set(RECTA_DESTINATION_NETWORKS);
const TRIAL_OUTCOMES: ReadonlySet<string> = new Set([
  "SAVING_FOUND",
  "NO_SAVING",
  "NOT_PROVEN",
  "NO_SAVING_EXPECTED",
]);

/**
 * RectaActionProvider gives an agent a free second opinion on a cross-chain stablecoin transfer before it sends it:
 * whether Recta can prove a cheaper route than the one the agent would use, at the same chain state.
 *
 * It only reads: it never signs and never sends a transaction, and it needs no API key. Recta's answers are treated
 * as untrusted: each action returns only an allowlist of typed fields, checks them against what the agent asked, and
 * sanitizes every string from the API before it reaches the model.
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
(declarable_baselines) and the contracts a Recta route would touch. It never reveals a route, quote or saving.
`,
    schema: RectaCorridorSchema,
  })
  async checkRouteCoverage(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof RectaCorridorSchema>,
  ): Promise<string> {
    try {
      const corridor = this.corridorOf(walletProvider, args);
      const reply = await this.fetchJson(
        `/v1/golden-corridor/fit?${new URLSearchParams(corridor)}`,
        RECTA_READ_TIMEOUT_MS,
      );
      if (!reply.ok) return JSON.stringify(refusalOf(reply));
      const body = reply.json;
      return JSON.stringify({
        covered: body.covered === true,
        corridor: answeredCorridorOf(body.corridor, corridor),
        ...optional("reason", codeOf(body.reason)),
        ...optional(
          "providers_compared",
          listOf(body.providers_compared, v => matchOf(v, NAME)),
        ),
        ...optional("declarable_baselines", listOf(body.declarable_baselines, declarableOf)),
        ...optional(
          "covered_from_same_origin",
          listOf(body.covered_from_same_origin, v => {
            const d = objectOf(v);
            const network = matchOf(d?.destination_network, NAME);
            // Only destinations this provider can ask about.
            if (!DESTINATIONS.has(network ?? "")) return undefined;
            const asset = codeOf(d?.destination_asset);
            return network && asset
              ? { destination_network: network, destination_asset: asset }
              : undefined;
          }),
        ),
        ...optional("contracts_touched", contractsOf(body.contracts_touched)),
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
      const corridor = this.corridorOf(walletProvider, args);
      const reply = await this.fetchJson(
        `/v1/golden-corridor/saving-odds?${new URLSearchParams(corridor)}`,
        RECTA_READ_TIMEOUT_MS,
      );
      if (!reply.ok) return JSON.stringify(refusalOf(reply));
      const body = reply.json;
      const total = objectOf(body.total);
      return JSON.stringify({
        covered: body.covered === true,
        corridor: answeredCorridorOf(body.corridor, corridor),
        total: { decisions: countOf(total?.decisions), with_saving: countOf(total?.with_saving) },
        rows:
          listOf(body.rows, v => {
            const row = objectOf(v);
            const range = objectOf(row?.amount_range);
            const from = matchOf(range?.from, DIGITS);
            const to = matchOf(range?.to, DIGITS);
            const decisions = countOf(row?.decisions);
            const withSaving = countOf(row?.with_saving);
            if (!from || !to || decisions === undefined || withSaving === undefined)
              return undefined;
            return {
              amount_range: { from, to },
              decisions,
              with_saving: withSaving,
              ...optional("first_decided_at", matchOf(row?.first_decided_at, ISO_TIME)),
              ...optional("last_decided_at", matchOf(row?.last_decided_at, ISO_TIME)),
            };
          }) ?? [],
      });
    } catch (error) {
      return `Error reading Recta: ${errorText(error)}`;
    }
  }

  /**
   * Asks Recta whether a cheaper route than the agent's own can be proven for a planned transfer.
   *
   * @param walletProvider - The wallet provider, whose network is the source and whose address is the sender.
   * @param args - The planned transfer and the route the agent would use without Recta.
   * @returns Recta's trial answer as JSON, or an error message.
   */
  @CreateAction({
    name: "compare_bridge_route",
    description: `
This tool asks Recta, before a cross-chain stablecoin transfer from the wallet's current network, whether it can prove
a cheaper route than the one the agent would use (baselineProvider), at the same chain state. Free, unsigned, stored
nowhere, and it moves nothing.

It takes the following inputs:
- destinationNetwork: Recta's name for the destination network (e.g. 'arbitrum', 'base', 'ethereum')
- asset: (Optional) the stablecoin, defaults to USDC
- amount: the amount in whole units (e.g. '6000')
- baselineProvider: the route the agent would actually use without Recta (e.g. 'stargate_v2', 'across', 'lifi')
- recipient: (Optional) who receives the funds, defaults to the wallet address

The answer says whether a saving was found, its lower bound in USDC and Recta's fee: exactly 5% of that saving, charged
only if the agent then executes Recta's route. No saving means nothing is owed and the agent keeps its own route.
It names no route; to get and execute one, the agent signs a request with @recta/client or the @recta/mcp server.
Limited to 3 calls a day per IP address.
`,
    schema: RectaCompareRouteSchema,
  })
  async compareBridgeRoute(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof RectaCompareRouteSchema>,
  ): Promise<string> {
    try {
      const corridor = this.corridorOf(walletProvider, args);
      const sender = walletProvider.getAddress();
      if (!ADDRESS.test(sender)) throw new Error("the wallet address is not an EVM address");
      const fees = await walletProvider.getPublicClient().estimateFeesPerGas();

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
      return JSON.stringify(trialAnswerOf(reply.json, args.baselineProvider));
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
    RECTA_NETWORK_BY_CHAIN_ID[network.chainId] !== undefined;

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
  ): Record<
    "source_network" | "source_asset" | "destination_network" | "destination_asset",
    string
  > {
    const chainId = walletProvider.getNetwork().chainId;
    const sourceNetwork = chainId === undefined ? undefined : RECTA_NETWORK_BY_CHAIN_ID[chainId];
    if (sourceNetwork === undefined)
      throw new Error(`Recta routes cannot start on chain ${chainId}`);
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
      throw new Error(`Recta answered HTTP ${response.status} without a JSON body`);
    }
    const json = objectOf(parsed);
    if (json === undefined)
      throw new Error(`Recta answered HTTP ${response.status} without a JSON object`);
    return { ok: response.ok, status: response.status, json };
  }
}

/**
 * Reads a response body up to a size cap, without buffering more than the cap.
 *
 * @param response - The response.
 * @param maxBytes - The largest body accepted.
 * @returns The body as text.
 */
async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const tooLarge = () => new Error(`Recta's answer is larger than ${maxBytes} bytes`);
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
 * @returns The typed answer for the agent.
 */
function trialAnswerOf(body: Json, baselineProvider: string): Json {
  const outcome = typeof body.outcome === "string" ? body.outcome : undefined;
  if (outcome === undefined || !TRIAL_OUTCOMES.has(outcome)) {
    throw new Error("Recta's answer has no known outcome");
  }
  if (body.baseline_provider !== baselineProvider) {
    throw new Error("Recta's answer is for another route than the one declared");
  }
  const common = {
    outcome,
    baseline_provider: baselineProvider,
    billable: false,
    ...optional("observed_at", matchOf(body.observed_at, ISO_TIME)),
    ...optional("valid_for_seconds", countOf(body.valid_for_seconds)),
  };
  if (outcome === "SAVING_FOUND") {
    const saving = atomicOf(body.saving_usdc_atomic);
    const fee = atomicOf(body.recta_fee_usdc_atomic);
    if (saving === undefined || fee === undefined || saving <= 0n) {
      throw new Error("Recta's answer has no valid saving");
    }
    // Recta's fee is exactly 5 % of the saving: an answer that says otherwise is not passed on.
    if (fee !== (saving * RECTA_FEE_BPS) / 10_000n) {
      throw new Error("Recta's fee in the answer is not 5 % of its saving");
    }
    return {
      ...common,
      saving_usdc: usdcOf(saving),
      recta_fee_usdc: usdcOf(fee),
      you_keep_usdc: usdcOf(saving - fee),
      route: "withheld",
      note: "The saving is a lower bound over the declared route. Recta's fee is 5 % of the saving verified on chain after the agent executes Recta's route, nothing if none. To get the route, sign the same request with @recta/client or @recta/mcp.",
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
          : { reason: codeOf(unverified.reason) ?? null, axis: codeOf(unverified.axis) ?? null },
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
 * The allowlisted fields of a refusal (any non-2xx answer).
 *
 * @param reply - Recta's reply.
 * @returns The typed refusal for the agent.
 */
function refusalOf(reply: RectaReply): Json {
  const body = reply.json;
  return {
    status: "REFUSED",
    http_status: reply.status,
    reason_code: codeOf(body.reason_code) ?? "UNKNOWN",
    ...optional("field", matchOf(body.field, FIELD)),
    ...optional("message", textOf(body.message)),
    ...optional("retryable", typeof body.retryable === "boolean" ? body.retryable : undefined),
    ...optional("retry_after_seconds", countOf(body.retry_after_seconds)),
  };
}

/**
 * The corridor Recta says it answered for, or the one asked when its answer does not name a valid one.
 *
 * @param value - The answer's corridor.
 * @param asked - The corridor asked.
 * @returns The corridor.
 */
function answeredCorridorOf(value: unknown, asked: Record<string, string>): Record<string, string> {
  const c = objectOf(value);
  const out: Record<string, string> = {};
  for (const key of Object.keys(asked)) {
    const v = key.endsWith("_network") ? matchOf(c?.[key], NAME) : codeOf(c?.[key]);
    out[key] = v ?? asked[key];
  }
  return out;
}

/**
 * One declarable baseline.
 *
 * @param value - The raw entry.
 * @returns The typed entry, or undefined.
 */
function declarableOf(value: unknown): Json | undefined {
  const d = objectOf(value);
  const provider = matchOf(d?.baseline_provider, NAME);
  if (provider === undefined) return undefined;
  return {
    baseline_provider: provider,
    ...optional("requires", codeOf(d?.requires)),
    ...optional("baseline_only", d?.baseline_only === true ? true : undefined),
  };
}

/**
 * The contracts a Recta route on the corridor would touch.
 *
 * @param value - The raw `contracts_touched`.
 * @returns The typed contracts, or undefined.
 */
function contractsOf(value: unknown): Json | undefined {
  const c = objectOf(value);
  if (c === undefined) return undefined;
  return {
    approvals:
      listOf(c.approvals, v => {
        const a = objectOf(v);
        const asset = codeOf(a?.asset);
        const token = matchOf(a?.token, ADDRESS);
        const spenders = listOf(a?.spenders, s => matchOf(s, ADDRESS));
        return asset && token && spenders ? { asset, token, spenders } : undefined;
      }) ?? [],
    call_targets:
      listOf(c.call_targets, v => {
        const t = objectOf(v);
        const address = matchOf(t?.address, ADDRESS);
        return address
          ? { address, protocols: listOf(t?.protocols, p => matchOf(p, NAME)) ?? [] }
          : undefined;
      }) ?? [],
  };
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
 * An upper-case code such as a reason code or an asset, or undefined.
 *
 * @param value - The value.
 * @returns The code, or undefined.
 */
function codeOf(value: unknown): string | undefined {
  return matchOf(value, CODE);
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
 * A USDC amount in atomic units (6 decimals), or undefined.
 *
 * @param value - The value, a base-10 integer string.
 * @returns The amount, or undefined.
 */
function atomicOf(value: unknown): bigint | undefined {
  return typeof value === "string" && DIGITS.test(value) ? BigInt(value) : undefined;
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
 * Free text from Recta, sanitized and capped, or undefined.
 *
 * @param value - The value.
 * @returns The sanitized text, or undefined.
 */
function textOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = sanitizeOnchainMetadata(value, MAX_MESSAGE_LENGTH);
  return text === "" ? undefined : text;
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
 * A short description of an error raised by this provider or by fetch.
 *
 * @param error - The error.
 * @returns The description.
 */
function errorText(error: unknown): string {
  if (error instanceof Error && error.name === "TimeoutError")
    return "Recta did not answer in time";
  return error instanceof Error ? error.message : String(error);
}

export const rectaActionProvider = () => new RectaActionProvider();
