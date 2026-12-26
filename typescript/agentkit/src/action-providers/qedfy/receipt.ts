import { QEDFY_CHAIN_ID, QEDFY_ISSUER_KEYS, QEDFY_STATS_DOMAIN } from "./constants";

/** Verdict encoded in an M4CALL01 receipt. */
export type QedfyVerdict = "ALLOW" | "BLOCK" | "INVALID";

/** Fields of a 332-byte M4CALL01 receipt. */
export interface QedfyReceiptFields {
  chainId: number;
  reqSha256: string;
  payer: string;
  tx: string;
  block: number;
  amountAtoms: number;
  issued: number;
  status: number;
  verdict: QedfyVerdict;
}

/** Result of offline receipt verification. */
export interface QedfyReceiptCheck {
  valid: boolean;
  reasons: string[];
  verdict: QedfyVerdict | null;
  receiptSha256: string | null;
  fields: QedfyReceiptFields | null;
}

const VERDICTS: Record<number, QedfyVerdict> = { 1: "ALLOW", 2: "BLOCK", 3: "INVALID" };

const hexToBytes = (h: string): Uint8Array => {
  const s = h.trim().replace(/^0x/i, "");
  if (!/^([0-9a-fA-F]{2})*$/.test(s)) throw new Error("not hex");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
};

const bytesToHex = (b: Uint8Array): string =>
  Array.from(b, v => v.toString(16).padStart(2, "0")).join("");

/**
 * Canonical JSON as the QEDFY node hashes it: sorted keys, no whitespace, integers only, non-ASCII escaped.
 *
 * @param x - The value to serialize
 * @returns The canonical JSON string
 */
export function canonicalJson(x: unknown): string {
  const c = (v: unknown): string => {
    if (v === null || typeof v !== "object") {
      if (typeof v === "number" && !Number.isSafeInteger(v)) throw new Error("integers only");
      return JSON.stringify(v);
    }
    if (Array.isArray(v)) return "[" + v.map(c).join(",") + "]";
    const o = v as Record<string, unknown>;
    return (
      "{" +
      Object.keys(o)
        .sort()
        .map(k => JSON.stringify(k) + ":" + c(o[k]))
        .join(",") +
      "}"
    );
  };
  return c(x).replace(
    /[\u007f-\uffff]/g,
    ch => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

/**
 * SHA-256 of a UTF-8 string or bytes, hex encoded.
 *
 * @param data - Input string or bytes
 * @returns Lowercase hex digest
 */
export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource)));
}

const ed25519Verify = async (
  keyHex: string,
  sig: Uint8Array,
  msg: Uint8Array,
): Promise<boolean> => {
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      hexToBytes(keyHex) as BufferSource,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      sig as BufferSource,
      msg as BufferSource,
    );
  } catch {
    return false;
  }
};

/**
 * Parses a 332-byte M4CALL01 frame.
 *
 * @param frame - Receipt bytes
 * @returns Parsed receipt fields
 */
export function parseReceipt(frame: Uint8Array): QedfyReceiptFields {
  if (frame.length !== 332) throw new Error(`M4CALL01 is 332 bytes; got ${frame.length}`);
  if (new TextDecoder().decode(frame.slice(0, 10)) !== "M4-CALL-v1")
    throw new Error("not an M4CALL01 receipt");
  const dv = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const u64 = (o: number) => Number(dv.getBigUint64(o, false));
  const verdict = VERDICTS[frame[229]];
  if (!verdict) throw new Error(`unknown verdict byte ${frame[229]}`);
  return {
    chainId: u64(16),
    reqSha256: bytesToHex(frame.slice(56, 88)),
    payer: "0x" + bytesToHex(frame.slice(120, 140)),
    tx: "0x" + bytesToHex(frame.slice(140, 172)),
    block: u64(172),
    amountAtoms: u64(212),
    issued: u64(220),
    status: frame[228],
    verdict,
  };
}

/**
 * Verifies an M4CALL01 receipt offline: pinned Ed25519 issuer key, Base chain id, status, and optionally the
 * exact request bytes, payer and amount. Never throws: a bad receipt returns valid=false with reasons.
 *
 * @param receiptHex - Receipt as hex
 * @param expect - Optional bindings to check
 * @param expect.request - Exact request body the receipt must cover
 * @param expect.payer - Payer address the receipt must name
 * @param expect.amountAtoms - Amount in USDC atoms the receipt must name
 * @param trustedKeys - Trusted issuer keys (default: the pinned QEDFY key)
 * @returns Verification result
 */
export async function verifyQedfyReceipt(
  receiptHex: string,
  expect: { request?: string; payer?: string; amountAtoms?: number } = {},
  trustedKeys: readonly string[] = QEDFY_ISSUER_KEYS,
): Promise<QedfyReceiptCheck> {
  const r: QedfyReceiptCheck = {
    valid: false,
    reasons: [],
    verdict: null,
    receiptSha256: null,
    fields: null,
  };
  let frame: Uint8Array;
  let f: QedfyReceiptFields;
  try {
    frame = hexToBytes(receiptHex);
    f = parseReceipt(frame);
  } catch (e) {
    r.reasons.push(e instanceof Error ? e.message : String(e));
    return r;
  }
  r.fields = f;
  r.verdict = f.verdict;
  r.receiptSha256 = await sha256Hex(frame);
  let signed = false;
  for (const k of trustedKeys) {
    if (await ed25519Verify(k, frame.slice(268, 332), frame.slice(0, 268))) {
      signed = true;
      break;
    }
  }
  if (!signed) r.reasons.push("not signed by the pinned QEDFY issuer key");
  if (f.status !== 1) r.reasons.push(`status byte ${f.status}`);
  if (f.chainId !== QEDFY_CHAIN_ID) r.reasons.push(`chain ${f.chainId}`);
  if (expect.request !== undefined && (await sha256Hex(expect.request)) !== f.reqSha256) {
    r.reasons.push("receipt does not cover this request");
  }
  if (expect.payer && f.payer.toLowerCase() !== expect.payer.toLowerCase())
    r.reasons.push(`payer ${f.payer}`);
  if (expect.amountAtoms !== undefined && f.amountAtoms !== expect.amountAtoms) {
    r.reasons.push(`amount ${f.amountAtoms}`);
  }
  r.valid = r.reasons.length === 0;
  return r;
}

/**
 * Verifies the node-signed /v1/stats document against the pinned issuer key.
 *
 * @param doc - Parsed /v1/stats JSON
 * @param doc.node_pubkey - Issuer key named by the node
 * @param doc.stats - Stats object that was signed
 * @param doc.signed_sha256 - SHA-256 of the canonical signed document
 * @param doc.signature - Ed25519 signature over that digest
 * @param trustedKeys - Trusted issuer keys (default: the pinned QEDFY key)
 * @returns true if the stats are signed by a trusted key
 */
export async function verifyQedfyStats(
  doc: { node_pubkey?: string; stats?: unknown; signed_sha256?: string; signature?: string },
  trustedKeys: readonly string[] = QEDFY_ISSUER_KEYS,
): Promise<boolean> {
  try {
    if (!doc.node_pubkey || !trustedKeys.includes(doc.node_pubkey) || !doc.signature) return false;
    const h = await sha256Hex(
      canonicalJson({ domain: QEDFY_STATS_DOMAIN, node_pubkey: doc.node_pubkey, stats: doc.stats }),
    );
    if (h !== doc.signed_sha256) return false;
    return ed25519Verify(doc.node_pubkey, hexToBytes(doc.signature), hexToBytes(h));
  } catch {
    return false;
  }
}
