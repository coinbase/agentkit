import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { sanitizeOnchainMetadata } from "../../utils";
import { DeliveryScoreSchema, TxCheckSchema, isValidHttpsUrl } from "./schemas";

const TX_CHECK = "https://apexfaucet.xyz/api/x402/tx-check";
const DELIVERY_SCORE = "https://apexfaucet.xyz/api/x402/delivery-score";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 16_384;
const MAX_ACCEPTS = 5;
const MAX_REASONS = 10;

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const EVM_HEX_DATA_RE = /^0x(?:[0-9a-fA-F]{2})*$/;
const EVM_RAW_TX_RE = /^0x[0-9a-fA-F]+$/;
const WEI_VALUE_RE = /^\d{1,78}$/;
const SOLANA_PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SOLANA_TX_RE = /^[A-Za-z0-9+/=_-]{1,16384}$/;

type ResponseKind = "tx_check" | "delivery_score";

function cleanString(value: unknown, maxLength = 200): string | undefined {
  if (typeof value !== "string") return undefined;
  return sanitizeOnchainMetadata(value, maxLength);
}

function cleanNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function cleanBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function allowlistPaymentTerms(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  const result: Record<string, unknown> = {};
  const version = cleanNumber(raw.x402Version);
  if (version !== undefined) result.x402Version = version;
  if (Array.isArray(raw.accepts)) {
    result.accepts = raw.accepts
      .slice(0, MAX_ACCEPTS)
      .filter(isRecord)
      .map(entry => {
        const clean: Record<string, unknown> = {};
        for (const key of [
          "scheme",
          "network",
          "payTo",
          "asset",
          "amount",
          "maxAmountRequired",
          "resource",
          "mimeType",
        ] as const) {
          const v = cleanString(entry[key], 256);
          if (v !== undefined) clean[key] = v;
        }
        const timeout = cleanNumber(entry.maxTimeoutSeconds);
        if (timeout !== undefined) clean.maxTimeoutSeconds = timeout;
        return clean;
      });
  }
  return result;
}

function allowlistTxCheckResult(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  const out: Record<string, unknown> = {};
  const ok = cleanBoolean(raw.ok);
  if (ok !== undefined) out.ok = ok;
  const verdict = cleanString(raw.verdict, 32);
  if (verdict !== undefined) out.verdict = verdict;
  const chain = cleanString(raw.chain, 32);
  if (chain !== undefined) out.chain = chain;
  const chainId = cleanNumber(raw.chainId);
  if (chainId !== undefined) out.chainId = chainId;
  for (const key of ["to", "from", "selector", "sendsWei"] as const) {
    const v = cleanString(raw[key], 128);
    if (v !== undefined) out[key] = v;
  }
  if (Array.isArray(raw.reasons)) {
    out.reasons = raw.reasons
      .slice(0, MAX_REASONS)
      .filter(isRecord)
      .map(r => ({
        code: cleanString(r.code, 64),
        detail: cleanString(r.detail, 240),
      }));
  }
  if (isRecord(raw.simulation)) {
    out.simulation = {
      wouldSucceed: cleanBoolean(raw.simulation.wouldSucceed),
      reverted: cleanBoolean(raw.simulation.reverted),
      revertReason: raw.simulation.revertReason === null ? null : cleanString(raw.simulation.revertReason, 240),
      estimatedGas: raw.simulation.estimatedGas === null ? null : cleanString(raw.simulation.estimatedGas, 64),
    };
  }
  if (isRecord(raw.checked)) {
    out.checked = {
      simulation: cleanBoolean(raw.checked.simulation),
      approvals: cleanBoolean(raw.checked.approvals),
      drain: cleanString(raw.checked.drain, 32),
      exit: cleanString(raw.checked.exit, 32),
    };
  }
  if (isRecord(raw.exit)) {
    out.exit = {
      token: raw.exit.token === null ? null : cleanString(raw.exit.token, 128),
      verdict: raw.exit.verdict === null ? null : cleanString(raw.exit.verdict, 32),
    };
  }
  return out;
}

function allowlistDeliveryScoreResult(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  const out: Record<string, unknown> = {};
  const ok = cleanBoolean(raw.ok);
  if (ok !== undefined) out.ok = ok;
  const score = cleanNumber(raw.score);
  if (score !== undefined) out.score = score;
  const url = cleanString(raw.url, 512);
  if (url !== undefined) out.url = url;
  if (isRecord(raw.parts)) {
    out.parts = {
      uptime: cleanNumber(raw.parts.uptime),
      valid402: cleanNumber(raw.parts.valid402),
      price: cleanNumber(raw.parts.price),
      speed: cleanNumber(raw.parts.speed),
      testBuys: cleanNumber(raw.parts.testBuys),
    };
  }
  if (isRecord(raw.probe)) {
    out.probe = {
      status: cleanNumber(raw.probe.status),
      ms: cleanNumber(raw.probe.ms),
      method: cleanString(raw.probe.method, 16),
      valid402: cleanBoolean(raw.probe.valid402),
      priceUsd: cleanNumber(raw.probe.priceUsd),
      error: raw.probe.error === null ? null : cleanString(raw.probe.error, 200),
    };
  }
  if (isRecord(raw.uptime)) {
    out.uptime = {
      pct: raw.uptime.pct === null ? null : cleanNumber(raw.uptime.pct),
      samples: cleanNumber(raw.uptime.samples),
      status: raw.uptime.status === null ? null : cleanString(raw.uptime.status, 32),
      source: cleanString(raw.uptime.source, 32),
      measuredAt: cleanString(raw.uptime.measuredAt, 64),
    };
  }
  if (isRecord(raw.testBuys)) {
    out.testBuys = {
      n: cleanNumber(raw.testBuys.n),
      delivered: cleanNumber(raw.testBuys.delivered),
    };
  }
  return out;
}

async function readBoundedText(response: Response): Promise<string> {
  const contentLength = response.headers?.get?.("content-length");
  if (contentLength) {
    const parsedLength = Number(contentLength);
    if (Number.isFinite(parsedLength) && parsedLength > MAX_RESPONSE_BYTES) {
      throw new Error(`Response exceeds ${MAX_RESPONSE_BYTES} byte limit`);
    }
  }

  const reader = response.body?.getReader?.();
  if (!reader) {
    const fallback = await response.text();
    if (fallback.length > MAX_RESPONSE_BYTES) {
      throw new Error(`Response exceeds ${MAX_RESPONSE_BYTES} byte limit`);
    }
    return fallback;
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`Response exceeds ${MAX_RESPONSE_BYTES} byte limit`);
      }
      chunks.push(value);
    }
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

async function readPublic(url: string, kind: ResponseKind): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Network request failed";
    return JSON.stringify({
      success: false,
      error: sanitizeOnchainMetadata(message, 200),
    });
  }

  let text: string;
  try {
    text = await readBoundedText(response);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to read response";
    return JSON.stringify({
      success: false,
      http: response.status,
      error: sanitizeOnchainMetadata(message, 200),
    });
  }

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    return JSON.stringify({
      success: false,
      http: response.status,
      error: "Non-JSON response from API",
    });
  }

  if (response.status === 402) {
    return JSON.stringify({
      paid: false,
      http: 402,
      note: "Unpaid. Pay the returned x402 terms with your own wallet, then retry. Nothing was signed here.",
      terms: allowlistPaymentTerms(parsed),
    });
  }

  if (response.status >= 200 && response.status < 300) {
    const body =
      kind === "tx_check" ? allowlistTxCheckResult(parsed) : allowlistDeliveryScoreResult(parsed);
    return JSON.stringify({ http: response.status, body });
  }

  const errMsg = isRecord(parsed) ? cleanString(parsed.error, 200) : undefined;
  return JSON.stringify({
    success: false,
    http: response.status,
    error: errMsg || `Request failed with HTTP ${response.status}`,
  });
}

/**
 * ApexActionProvider calls the public APEX x402 routes.
 * It does not hold a key and it does not pay.
 */
export class ApexActionProvider extends ActionProvider {
  constructor() {
    super("apex", []);
  }

  @CreateAction({
    name: "tx_check",
    description: `Check one unsigned Base or Solana transaction and return SAFE or RISKY.
Base flags a simulation revert, an unlimited approval, an approval-for-all, a hidden token move, and one exit check.
Solana flags a simulation revert, a token drain, a delegate approval, and a rug mint.
Nothing is signed or broadcast. Price is 0.001 USDC. A free sample is at https://apexfaucet.xyz/tx-check.
On HTTP 402, pay the terms with your own wallet. Do not send a private key.`,
    schema: TxCheckSchema,
  })
  async txCheck(args: z.infer<typeof TxCheckSchema>): Promise<string> {
    const params = new URLSearchParams();
    const chain = args.chain || "base";
    if (chain === "solana") {
      params.set("chain", "solana");
      const signer = args.signer || args.from;
      const tx = args.tx || args.raw;
      if (!signer || !tx) {
        return JSON.stringify({
          success: false,
          error: "Solana needs signer (or from) and tx (or raw). Do not pass a private key.",
        });
      }
      if (!SOLANA_PUBKEY_RE.test(signer)) {
        return JSON.stringify({ success: false, error: "Invalid Solana signer address." });
      }
      if (!SOLANA_TX_RE.test(tx)) {
        return JSON.stringify({ success: false, error: "Invalid Solana transaction format." });
      }
      params.set("signer", signer);
      params.set("tx", tx);
    } else {
      if (!args.from) {
        return JSON.stringify({ success: false, error: "Base needs from, plus to and data, or raw." });
      }
      if (!EVM_ADDRESS_RE.test(args.from)) {
        return JSON.stringify({ success: false, error: "Invalid Base sender address." });
      }
      params.set("from", args.from);
      if (args.raw) {
        if (!EVM_RAW_TX_RE.test(args.raw)) {
          return JSON.stringify({ success: false, error: "Invalid Base raw transaction hex." });
        }
        params.set("raw", args.raw);
      } else {
        if (!args.to) return JSON.stringify({ success: false, error: "Base needs to and data, or raw." });
        if (!EVM_ADDRESS_RE.test(args.to)) {
          return JSON.stringify({ success: false, error: "Invalid Base target address." });
        }
        const data = args.data || "0x";
        if (!EVM_HEX_DATA_RE.test(data)) {
          return JSON.stringify({ success: false, error: "Invalid Base calldata hex." });
        }
        params.set("to", args.to);
        params.set("data", data);
        if (args.value !== undefined) {
          if (!WEI_VALUE_RE.test(args.value)) {
            return JSON.stringify({ success: false, error: "Invalid Base value in wei." });
          }
          params.set("value", args.value);
        }
      }
    }
    return readPublic(`${TX_CHECK}?${params.toString()}`, "tx_check");
  }

  @CreateAction({
    name: "delivery_score",
    description: `Score one https x402 URL from 0 to 100.
Five parts of 0 to 20: watchtower 7-day uptime for that exact URL, a valid unpaid 402, the USDC price, probe speed, and test buys already recorded.
This action does not pay the URL. A URL never bought scores 0 on test buys.
Price is 0.003 USDC. A free sample is at https://apexfaucet.xyz/delivery-score?url=https://apexfaucet.xyz/api/x402/page-markdown.
On HTTP 402, pay the terms with your own wallet.`,
    schema: DeliveryScoreSchema,
  })
  async deliveryScore(args: z.infer<typeof DeliveryScoreSchema>): Promise<string> {
    if (!isValidHttpsUrl(args.url)) {
      return JSON.stringify({
        success: false,
        error: "url must be a valid https:// URL without embedded credentials",
      });
    }
    const params = new URLSearchParams({ url: args.url });
    return readPublic(`${DELIVERY_SCORE}?${params.toString()}`, "delivery_score");
  }

  supportsNetwork = () => true;
}

export const apexActionProvider = () => new ApexActionProvider();
