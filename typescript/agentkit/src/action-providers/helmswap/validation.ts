/**
 * Validation and sanitization helpers for the HelmSwap action provider.
 *
 * @module helmswap
 */
import { Hex } from "viem";
import { sanitizeOnchainMetadata } from "../../utils";

/** Documented HelmSwap fee routers per chain (x-fee-router in https://helmswap.com/openapi.json). */
export const HELMSWAP_ROUTERS: Readonly<Record<string, string>> = {
  "1": "0xA93991fb66f3847Beab3B5e79B5da4F5c2184e52",
  "56": "0xA93991fb66f3847Beab3B5e79B5da4F5c2184e52",
  "999": "0x2384EFffE80523aAe945d996257810282D4E25eB",
  "4663": "0xA93991fb66f3847Beab3B5e79B5da4F5c2184e52",
  "5042": "0x917c533F38283898C6E6C0EEDA238AE6B7b90FD2",
  "8453": "0xB8da0dc565232632281738Bc0237409673D91487",
  "57073": "0xa6097c11a2A57bAEc02ebd180be567CA1cda288C",
  "99901": "0xa6097c11a2A57bAEc02ebd180be567CA1cda288C",
};

export const HELMSWAP_NATIVE_TOKEN = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
export const MAX_RESPONSE_BYTES = 512 * 1024;

export type HelmTxParams = { to: Hex; data: Hex; value?: bigint };
type FeeValue = string | number | boolean | null;

/**
 * Checks whether a value is a plain JSON object.
 *
 * @param value - The value to check
 * @returns True if the value is a non-array object
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Sanitizes untrusted text before returning it to the agent.
 *
 * @param value - The untrusted value
 * @param maxLength - Maximum number of characters to keep
 * @returns Sanitized text, or an empty string for non-string values
 */
export function safeText(value: unknown, maxLength = 300): string {
  if (typeof value !== "string") return "";
  const lineSafe = value.replace(/[\u2028\u2029]/g, "");
  return sanitizeOnchainMetadata(sanitizeOnchainMetadata(lineSafe, maxLength), maxLength);
}

/**
 * Validates that the API base URL uses HTTPS.
 *
 * @param baseUrl - The configured base URL
 * @returns The base URL without a trailing slash
 */
export function validateBaseUrl(baseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error("HelmSwap baseUrl must be a valid https:// URL");
  }
  if (
    !baseUrl.startsWith("https://") ||
    parsed.protocol !== "https:" ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    baseUrl.includes("?") ||
    baseUrl.includes("#") ||
    baseUrl.includes("\\") ||
    /[\s\p{Cc}\p{Cf}]/u.test(baseUrl)
  ) {
    throw new Error("HelmSwap baseUrl must be a valid https:// URL");
  }
  return baseUrl.replace(/\/$/, "");
}

/**
 * Reads a response body while enforcing a byte limit.
 *
 * @param response - The HTTP response
 * @returns The response body as text
 */
export async function readLimitedResponse(response: Response): Promise<string> {
  const tooLarge = new Error("HelmSwap response exceeded the maximum allowed size");
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw tooLarge;
  }
  if (!response.body) return "";

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw tooLarge;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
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
 * Parses an unsigned integer amount received from the API.
 *
 * @param value - The API value
 * @returns The validated decimal amount
 */
export function safeAmount(value: unknown): bigint {
  if (
    (typeof value === "string" && /^[0-9]{1,78}$/.test(value)) ||
    (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
  ) {
    return BigInt(value);
  }
  throw new Error("HelmSwap returned an invalid token amount");
}

/**
 * Keeps price impact only when it is a finite number.
 *
 * @param impact - The upstream price impact object
 * @returns The price impact percentage or null
 */
export function safePriceImpact(impact: unknown): number | string | null {
  if (!isRecord(impact)) return null;
  const value = impact.priceImpactPct;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^-?[0-9]{1,10}(\.[0-9]{1,10})?$/.test(value)) return value;
  return null;
}

const INTEGER_FEE_FIELDS = [
  "swapAmountIn",
  "feeAmount",
  "netOutAmount",
  "grossOutAmount",
  "referrerAmount",
  "treasuryAmount",
  "quotedOutNet",
];
const NUMBER_FEE_FIELDS = ["feeBps", "referrerShareBps", "operatorShareBps", "userShareBps"];

/**
 * Copies allowlisted scalar fields with the expected types.
 *
 * @param source - The upstream object
 * @param addresses - Address fields to allow
 * @param booleans - Boolean fields to allow
 * @returns The sanitized fields
 */
function pickFeeFields(
  source: Record<string, unknown>,
  addresses: string[],
  booleans: string[],
): Record<string, FeeValue> {
  const result: Record<string, FeeValue> = {};
  for (const key of INTEGER_FEE_FIELDS) {
    const value = source[key];
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      if (typeof value === "string" && /^[0-9]{1,78}$/.test(value)) result[key] = value;
      else if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
        result[key] = value;
    }
  }
  for (const key of NUMBER_FEE_FIELDS) {
    const value = source[key];
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      if (typeof value === "number" && Number.isFinite(value)) result[key] = value;
    }
  }
  for (const key of booleans) {
    if (typeof source[key] === "boolean") result[key] = source[key] as boolean;
  }
  for (const key of addresses) {
    const value = source[key];
    if (value === null) result[key] = null;
    else if (typeof value === "string" && /^0x[a-fA-F0-9]{40}$/.test(value)) result[key] = value;
  }
  if (typeof source.description === "string") {
    result.description = safeText(source.description, 1000);
  }
  return result;
}

/**
 * Returns only known, sanitized fields from a disclosed fee.
 *
 * @param fee - The upstream fee
 * @returns The sanitized fee or null
 */
export function safeFee(fee: unknown): Record<string, FeeValue | Record<string, FeeValue>> | null {
  if (!isRecord(fee)) return null;
  const result: Record<string, FeeValue | Record<string, FeeValue>> = pickFeeFields(
    fee,
    ["feeToken", "referrer"],
    ["disclosed"],
  );
  delete result.quotedOutNet;
  delete result.operatorShareBps;
  delete result.userShareBps;

  if (typeof fee.feePercent === "string" && /^[0-9]{1,3}(\.[0-9]{1,6})?%$/.test(fee.feePercent)) {
    result.feePercent = safeText(fee.feePercent, 20);
  }
  if (fee.feeFrom === "input" || fee.feeFrom === "output") result.feeFrom = fee.feeFrom;
  if (typeof fee.referrerSharePercent === "string") {
    result.referrerSharePercent = safeText(fee.referrerSharePercent, 100);
  }
  if (isRecord(fee.surplusShare)) {
    const surplus = fee.surplusShare;
    const picked = pickFeeFields(surplus, [], ["disclosed", "enabled"]);
    const clean: Record<string, FeeValue> = {};
    for (const key of [
      "disclosed",
      "enabled",
      "operatorShareBps",
      "userShareBps",
      "quotedOutNet",
      "description",
    ]) {
      if (Object.prototype.hasOwnProperty.call(picked, key)) clean[key] = picked[key];
    }
    if (
      typeof surplus.scope === "string" &&
      [
        "evm-fee-router",
        "solana-unsupported",
        "keeper-fill-off",
        "not-via-fee-router",
        "fee-router-undeployed",
      ].includes(surplus.scope)
    ) {
      clean.scope = surplus.scope;
    }
    result.surplusShare = clean;
  }
  return result;
}

/**
 * Sanitizes a bounded list of warnings.
 *
 * @param warnings - The upstream warnings
 * @returns The sanitized warning strings
 */
export function safeWarnings(warnings: unknown): string[] {
  if (!Array.isArray(warnings)) return [];
  return warnings
    .slice(0, 10)
    .filter((warning): warning is string => typeof warning === "string")
    .map(warning => safeText(warning, 300))
    .filter(warning => warning.length > 0);
}

/**
 * Parses the native value of an unsigned transaction.
 *
 * @param value - The value returned by the API
 * @returns The value in wei
 */
function parseTxValue(value: unknown): bigint {
  if (value === undefined || value === null) return 0n;
  if (
    typeof value === "string" &&
    value.length <= 80 &&
    /^(0|[1-9][0-9]*|0x[0-9a-fA-F]+)$/.test(value)
  ) {
    return BigInt(value);
  }
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return BigInt(value);
  }
  throw new Error("HelmSwap returned a transaction with an invalid value");
}

/**
 * Checks the basic shape of an unsigned transaction and its chain.
 *
 * @param tx - The unsigned transaction
 * @param chainId - The wallet's chain id
 * @returns The transaction object, value and data
 */
function readTx(tx: unknown, chainId: string): { to: string; data: Hex; value: bigint } {
  if (
    !isRecord(tx) ||
    typeof tx.to !== "string" ||
    !/^0x[a-fA-F0-9]{40}$/.test(tx.to) ||
    typeof tx.data !== "string" ||
    !/^0x([0-9a-fA-F]{2})*$/.test(tx.data)
  ) {
    throw new Error("HelmSwap returned an invalid transaction");
  }
  if (
    tx.chainId !== undefined &&
    typeof tx.chainId !== "number" &&
    typeof tx.chainId !== "string"
  ) {
    throw new Error("HelmSwap returned a transaction for a different chain");
  }
  if (tx.chainId !== undefined && String(tx.chainId) !== chainId) {
    throw new Error("HelmSwap returned a transaction for a different chain");
  }
  return { to: tx.to, data: tx.data as Hex, value: parseTxValue(tx.value) };
}

/**
 * Converts a validated transaction into wallet parameters.
 *
 * @param tx - The checked transaction fields
 * @param tx.to - The destination address
 * @param tx.data - The transaction calldata
 * @param tx.value - The native value in wei
 * @returns The wallet transaction parameters
 */
function walletTx(tx: { to: string; data: Hex; value: bigint }): HelmTxParams {
  return {
    to: tx.to as Hex,
    data: tx.data,
    ...(tx.value !== 0n ? { value: tx.value } : {}),
  };
}

/**
 * Validates all approvals and the swap before any transaction is signed.
 *
 * @param built - The unsigned transactions returned by HelmSwap
 * @param chainId - The wallet's chain id
 * @param sellToken - The token the user wants to sell
 * @param amountIn - The sell amount in base units
 * @returns The validated approvals and swap transaction
 */
export function validateBuiltSwap(
  built: unknown,
  chainId: string,
  sellToken: string,
  amountIn: string,
): { approvals: HelmTxParams[]; tx: HelmTxParams } {
  if (!isRecord(built)) throw new Error("HelmSwap returned an invalid swap");
  if (!/^[0-9]+$/.test(amountIn) || BigInt(amountIn) <= 0n) {
    throw new Error("Sell amount must be greater than zero");
  }
  const router = Object.prototype.hasOwnProperty.call(HELMSWAP_ROUTERS, chainId)
    ? HELMSWAP_ROUTERS[chainId].toLowerCase()
    : undefined;
  if (!router) throw new Error("HelmSwap has no known router for this chain");

  const amount = BigInt(amountIn);
  const native = sellToken.toLowerCase() === HELMSWAP_NATIVE_TOKEN;
  const swap = readTx(built.tx, chainId);
  if (swap.to.toLowerCase() !== router) {
    throw new Error("HelmSwap swap transaction does not target the known HelmSwap router");
  }
  if (native) {
    if (swap.value > amount) {
      throw new Error("HelmSwap swap value exceeds the requested sell amount");
    }
  } else if (swap.value !== 0n) {
    throw new Error("HelmSwap ERC-20 swap must not send native value");
  }

  const rawApprovals = built.approvals ?? [];
  if (!Array.isArray(rawApprovals) || rawApprovals.length > 2) {
    throw new Error("HelmSwap returned invalid approvals");
  }
  if (native && rawApprovals.length > 0) {
    throw new Error("HelmSwap must not return approvals when selling the native asset");
  }
  const approvals = rawApprovals.map((raw: unknown) => {
    const approval = readTx(raw, chainId);
    if (approval.to.toLowerCase() !== sellToken.toLowerCase()) {
      throw new Error("HelmSwap approval does not target the requested sell token");
    }
    if (approval.value !== 0n) {
      throw new Error("HelmSwap approval must not send native value");
    }
    const data = approval.data.toLowerCase();
    if (!/^0x095ea7b3[0-9a-f]{128}$/.test(data)) {
      throw new Error("HelmSwap approval is not a valid ERC-20 approve call");
    }
    const spenderWord = data.slice(10, 74);
    const approved = BigInt("0x" + data.slice(74));
    if (
      spenderWord !== router.slice(2).padStart(64, "0") ||
      (approved !== amount && approved !== 0n)
    ) {
      throw new Error(
        "HelmSwap approval must approve only the requested amount for the HelmSwap router",
      );
    }
    return walletTx(approval);
  });
  return { approvals, tx: walletTx(swap) };
}
