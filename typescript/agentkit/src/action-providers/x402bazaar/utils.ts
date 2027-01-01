import { PaymentPolicy } from "@x402/fetch";
import { sanitizeOnchainMetadata } from "../../utils";
import {
  MAX_PAYMENT_ATOMIC,
  MAX_REASONS,
  MAX_RESPONSE_BYTES,
  MAX_TEXT_LENGTH,
  PAYMENT_NETWORK,
  PAYMENT_RECIPIENT,
  REQUEST_TIMEOUT_MS,
  USDC_BASE_ADDRESS,
} from "./constants";

const VERDICTS = ["SAFE", "CAUTION", "AVOID", "UNKNOWN"];
const CONFIDENCE_LEVELS = ["high", "medium", "low"];

/**
 * The fields of an x402 Bazaar answer that are passed on to the model.
 */
export interface TokenVerdict {
  verdict: string;
  confidence: string | null;
  headline: string | null;
  reasons: string[];
  recommendedMaxSizeUsd: number | null;
}

/**
 * x402 client policy that keeps only the one payment this provider may sign: USDC on
 * Base, to the x402 Bazaar payout address, within the per-call cap. With nothing left
 * the x402 client refuses to pay.
 *
 * @param x402Version - The protocol version of the 402 challenge
 * @param requirements - The payment options the server offered
 * @returns The options that may be signed
 */
export const paymentPolicy: PaymentPolicy = (x402Version, requirements) =>
  requirements.filter(
    ({ scheme, network, asset, payTo, amount }) =>
      x402Version === 2 &&
      scheme === "exact" &&
      network === PAYMENT_NETWORK &&
      asset.toLowerCase() === USDC_BASE_ADDRESS.toLowerCase() &&
      payTo.toLowerCase() === PAYMENT_RECIPIENT.toLowerCase() &&
      /^[0-9]+$/.test(amount) &&
      BigInt(amount) <= MAX_PAYMENT_ATOMIC,
  );

/**
 * Fetch with a time limit that does not follow redirects, for the free and the paid path.
 *
 * @param input - The request or URL
 * @param init - The request options
 * @returns The response; a redirect is returned as is
 */
export const boundedFetch: typeof fetch = (input, init) =>
  fetch(input, {
    ...init,
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

/**
 * Reads a JSON body, and gives up when it is larger than MAX_RESPONSE_BYTES.
 *
 * @param response - The response to read
 * @returns The parsed body
 */
export async function readBoundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("Empty response");
  }

  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error("Response too large");
    }
    chunks.push(value);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    // The parser's own message quotes the body.
    throw new Error("Response is not valid JSON");
  }
}

/**
 * Strips control, bidi and zero-width characters from a text and caps its length.
 *
 * @param value - A value from the response
 * @returns The clean text, or null when there is none
 */
export function cleanText(value: unknown): string | null {
  return typeof value === "string" ? sanitizeOnchainMetadata(value, MAX_TEXT_LENGTH) || null : null;
}

/**
 * Picks the expected verdict fields out of an answer. Everything else is dropped.
 *
 * @param body - The parsed response body; the free tier wraps the verdict in `data`
 * @returns The verdict, or null when the answer holds none
 */
export function parseVerdict(body: unknown): TokenVerdict | null {
  const outer = (body ?? {}) as Record<string, unknown>;
  const raw = (outer.data ?? outer) as Record<string, unknown>;
  if (!VERDICTS.includes(raw.verdict as string)) {
    return null;
  }

  const size = raw.recommendedMaxSizeUsd;
  const reasons = Array.isArray(raw.reasons) ? raw.reasons : [];
  return {
    verdict: raw.verdict as string,
    confidence: CONFIDENCE_LEVELS.includes(raw.confidence as string)
      ? (raw.confidence as string)
      : null,
    headline: cleanText(raw.headline),
    reasons: reasons
      .slice(0, MAX_REASONS)
      .map(cleanText)
      .filter((reason): reason is string => reason !== null),
    recommendedMaxSizeUsd:
      typeof size === "number" && Number.isFinite(size) && size >= 0 ? size : null,
  };
}
