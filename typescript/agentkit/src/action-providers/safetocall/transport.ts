import { createNoRedirectFetch } from "../x402/utils";
import {
  SAFETOCALL_MAX_HEADER_CHARS,
  SAFETOCALL_MAX_RESPONSE_BYTES,
  SAFETOCALL_PAYMENT_ASSET,
  SAFETOCALL_PAYMENT_NETWORKS,
  SAFETOCALL_PAYMENT_RECIPIENT,
} from "./constants";

// Lower-case scheme, host (name, IPv4 or bracketed IPv6), optional port and path. No credentials,
// query, fragment, whitespace, backslash or non-ASCII character.
const API_BASE_URL_REGEX =
  /^https:\/\/(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?(?:\/[A-Za-z0-9._~%/-]*)?$/;

/**
 * Validates the API base URL. The free-tier signature and payments are sent to this host, so only a
 * plain https:// URL is accepted.
 *
 * @param url - The configured base URL
 * @returns The same URL
 */
export function validateApiBaseUrl(url: string): string {
  let valid = typeof url === "string" && API_BASE_URL_REGEX.test(url);
  try {
    new URL(url);
  } catch {
    valid = false;
  }
  if (!valid) {
    // The value is not repeated: it can hold credentials.
    throw new Error(
      "Invalid SafeToCall API base URL (apiBaseUrl or SAFETOCALL_API_URL): it must start with https:// and have no credentials, query, fragment or whitespace",
    );
  }
  return url;
}

/**
 * Reads a response body up to SAFETOCALL_MAX_RESPONSE_BYTES and stops there, whatever
 * content-length says.
 *
 * @param response - The response
 * @returns The body bytes
 */
async function readCappedBody(response: Response): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body) {
    // Leaving the loop early cancels the stream.
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > SAFETOCALL_MAX_RESPONSE_BYTES) {
        throw new Error(
          `SafeToCall response too large (over ${SAFETOCALL_MAX_RESPONSE_BYTES} bytes); no verdict`,
        );
      }
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks);
}

/**
 * Wraps a fetch so that every request it makes (including a paid retry) is sent without following
 * redirects, a redirect answer is an error, and headers and body are bounded before anything
 * decodes or parses them.
 *
 * @param baseFetch - The fetch implementation to wrap
 * @returns The guarded fetch
 */
export function createGuardedFetch(baseFetch: typeof fetch): typeof fetch {
  const noRedirectFetch = createNoRedirectFetch(baseFetch);
  return async (input, init) => {
    const response = await noRedirectFetch(input, init);
    if (
      response.redirected ||
      response.type === "opaqueredirect" ||
      (response.status >= 300 && response.status < 400)
    ) {
      throw new Error("SafeToCall answered with a redirect; it was not followed (no verdict)");
    }
    for (const name of ["payment-required", "x-payment-required"]) {
      if ((response.headers.get(name)?.length ?? 0) > SAFETOCALL_MAX_HEADER_CHARS) {
        throw new Error(
          `SafeToCall ${name} header too large (over ${SAFETOCALL_MAX_HEADER_CHARS} characters); no verdict`,
        );
      }
    }
    const body = await readCappedBody(response);
    // The body is already decoded.
    const headers = new Headers(response.headers);
    headers.delete("content-encoding");
    headers.delete("content-length");
    return new Response(body.length > 0 ? body : null, { status: response.status, headers });
  };
}

/**
 * Compares two hex addresses without regard to letter case.
 *
 * @param value - The untrusted value
 * @param expected - The expected address
 * @returns True when value is the expected address
 */
function isAddressEqual(value: unknown, expected: string): boolean {
  return typeof value === "string" && value.toLowerCase() === expected.toLowerCase();
}

/**
 * Checks a payment option of a 402 answer against the pinned payment: scheme `exact` as a plain USDC
 * transfer authorization on Base, to SafeToCall's receiving address. Nothing here is taken from the
 * server.
 *
 * @param x402Version - The x402 version of the 402 answer
 * @param option - The payment option
 * @returns True when the option may be paid
 */
export function isPinnedPaymentOption(x402Version: number, option: unknown): boolean {
  if (typeof option !== "object" || option === null) {
    return false;
  }
  const { scheme, network, asset, payTo, extra } = option as Record<string, unknown>;
  const { assetTransferMethod, paymentFlow } = (extra ?? {}) as Record<string, unknown>;
  return (
    scheme === "exact" &&
    network !== undefined &&
    network === SAFETOCALL_PAYMENT_NETWORKS[x402Version] &&
    isAddressEqual(asset, SAFETOCALL_PAYMENT_ASSET) &&
    isAddressEqual(payTo, SAFETOCALL_PAYMENT_RECIPIENT) &&
    (assetTransferMethod ?? "eip3009") === "eip3009" &&
    (paymentFlow ?? "authorization") === "authorization"
  );
}
