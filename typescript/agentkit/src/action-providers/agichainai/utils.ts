import { sanitizeOnchainMetadata } from "../../utils";

/** Longest array that is passed on to the agent. */
const MAX_ITEMS = 20;

/**
 * Describes which fields of an untrusted response may be passed on:
 * a number is a string with that maximum length, an array holds items of one shape.
 */
export type Shape = number | "number" | "boolean" | [Shape] | { [key: string]: Shape };

/**
 * Copies only the allowlisted fields of an untrusted value and sanitizes every string.
 * Anything missing or of another type is left out.
 *
 * @param value - The untrusted value.
 * @param shape - The allowlisted shape.
 * @returns The copy, or undefined when the value does not match the shape.
 */
export function pickFields(value: unknown, shape: Shape): unknown {
  if (typeof shape === "number") {
    return typeof value === "string" ? sanitizeOnchainMetadata(value, shape) : undefined;
  }
  if (shape === "boolean") return typeof value === "boolean" ? value : undefined;
  if (shape === "number") {
    const isNumeric =
      typeof value === "number" || (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value));
    return isNumeric && Number.isFinite(Number(value)) ? Number(value) : undefined;
  }
  if (Array.isArray(shape)) {
    if (!Array.isArray(value)) return undefined;
    return value
      .slice(0, MAX_ITEMS)
      .map(item => pickFields(item, shape[0]))
      .filter(item => item !== undefined);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(shape)
      .map(([key, inner]) => [key, pickFields(source[key], inner)] as const)
      .filter(([, picked]) => picked !== undefined),
  );
}

/**
 * Reads a JSON object from a response without ever buffering more than `maxBytes`.
 *
 * @param response - The fetch response.
 * @param maxBytes - The size limit.
 * @returns The parsed object, or an empty object when the body is not a JSON object.
 */
export async function readJsonCapped(
  response: Response,
  maxBytes: number,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<Record<string, any>> {
  const reader = response.body?.getReader();
  if (!reader) return {};
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error("response is too large");
    }
    chunks.push(value);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
