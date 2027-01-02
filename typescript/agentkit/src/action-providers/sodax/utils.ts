import { decodeFunctionData, erc20Abi, isAddress, isHex } from "viem";
import { sanitizeOnchainMetadata } from "../../utils";
import {
  SODAX_MAX_IDENTIFIER_LENGTH,
  SODAX_MAX_MESSAGE_LENGTH,
  SODAX_MAX_RESPONSE_BYTES,
  SODAX_NATIVE_TOKEN_ADDRESS,
  SODAX_REQUEST_TIMEOUT_MS,
} from "./constants";
import { SodaxEvmTx, SodaxToken } from "./types";

/**
 * Options shared by every SODAX API request.
 */
export interface SodaxRequestOptions {
  /** Base URL of the SODAX Swaps API. */
  baseUrl: string;
  /** Optional SODAX partner API key, sent as the `x-api-key` header. */
  apiKey?: string;
}

/**
 * Checks that a SODAX Swaps API base URL uses HTTPS, so requests and the API key never travel
 * in clear text, and removes trailing slashes.
 *
 * @param baseUrl - The configured base URL.
 * @returns The base URL without trailing slashes.
 */
export function parseBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  let url: URL | undefined;
  try {
    url = new URL(trimmed);
  } catch {
    // Not a URL at all: reported below.
  }
  // The value is not echoed in these errors, because a URL can hold credentials.
  if (url?.protocol !== "https:") {
    throw new Error("SODAX baseUrl must be a valid URL that starts with https://");
  }
  // Fetch refuses URLs with credentials and quotes them in its error. Paths are appended to
  // the base URL, so a query or fragment would swallow them.
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("SODAX baseUrl must not contain credentials, a query or a fragment");
  }
  return trimmed.replace(/\/+$/, "");
}

/**
 * Cleans an untrusted value from the SODAX API or the chain before it is shown to the agent.
 *
 * Use the result for display only: token lookups, comparisons and requests keep the raw value.
 *
 * @param value - The untrusted value. Values that are not strings are serialised first.
 * @param maxLength - Maximum length of the result. Defaults to the shared 50 characters.
 * @returns The cleaned text, or an empty string for a missing value.
 */
export function displayText(value: unknown, maxLength?: number): string {
  if (value === undefined || value === null) {
    return "";
  }
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "");
  // Line breaks are control characters, so turn them into spaces before they are stripped.
  return sanitizeOnchainMetadata(text.replace(/\s+/g, " "), maxLength);
}

/**
 * Formats a caught error for agent-facing output. Error messages can quote text from the
 * SODAX API, the wallet or the chain, so they are cleaned like any other untrusted string.
 *
 * @param error - The caught error.
 * @returns The cleaned error message.
 */
export function errorText(error: unknown): string {
  return displayText(
    error instanceof Error ? error.message : String(error),
    SODAX_MAX_MESSAGE_LENGTH,
  );
}

/**
 * Reads a response body as text and stops as soon as it exceeds the size limit. The
 * `content-length` header is only a first check, because it can be missing or wrong.
 *
 * @param response - The fetch response.
 * @param route - API route, used in error messages.
 * @returns The response body.
 */
async function readResponseText(response: Response, route: string): Promise<string> {
  const tooLarge = () =>
    new Error(`SODAX API ${route} returned more than ${SODAX_MAX_RESPONSE_BYTES} bytes`);

  if (Number(response.headers.get("content-length")) > SODAX_MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  if (!response.body) {
    return "";
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return text + decoder.decode();
    }
    received += value.byteLength;
    if (received > SODAX_MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    text += decoder.decode(value, { stream: true });
  }
}

/**
 * Sends a request to the SODAX Swaps API and returns the parsed JSON body.
 *
 * Redirects are not followed and the response size is capped.
 *
 * @param options - Base URL and optional API key.
 * @param path - Path below the Swaps API base URL, e.g. `/quote`.
 * @param body - JSON body for POST requests. GET is used when omitted.
 * @returns The parsed response body.
 */
export async function sodaxRequest<T>(
  options: SodaxRequestOptions,
  path: string,
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (options.apiKey) {
    headers["x-api-key"] = options.apiKey;
  }

  const route = path.split("?")[0];
  const response = await fetch(`${options.baseUrl}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    // A redirect must never be followed: it would send the API key to another URL.
    redirect: "manual",
    signal: AbortSignal.timeout(SODAX_REQUEST_TIMEOUT_MS),
  });

  // With redirect "manual", Node returns the 3xx response and browsers an opaque redirect.
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(
      `SODAX API ${route} answered with a redirect, which is not followed. Check that baseUrl points to the SODAX Swaps API`,
    );
  }

  const text = await readResponseText(response, route);
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = undefined;
  }

  if (!response.ok) {
    const message =
      json && typeof json === "object" && "message" in json
        ? (json as { message: unknown }).message
        : text;
    throw new Error(
      `SODAX API ${route} returned ${response.status}: ${displayText(message, SODAX_MAX_MESSAGE_LENGTH)}`,
    );
  }

  if (json === undefined) {
    throw new Error(`SODAX API ${route} returned a non-JSON response`);
  }

  return json as T;
}

/**
 * Keeps the well-formed entries of a token list returned by the SODAX API, so a malformed
 * entry cannot break token lookups or amount conversion.
 *
 * @param value - The token list as returned by the API.
 * @returns The tokens that have a symbol, an address and decimals that fit an ERC20 uint8.
 */
export function parseTokens(value: unknown): SodaxToken[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(
    (token): token is SodaxToken =>
      typeof token?.symbol === "string" &&
      typeof token.address === "string" &&
      Number.isInteger(token.decimals) &&
      token.decimals >= 0 &&
      token.decimals <= 255,
  );
}

/**
 * Finds a token in a SODAX token list by address or symbol.
 *
 * EVM addresses match case-insensitively; other addresses (e.g. Solana mints) must match
 * exactly. Symbols match case-insensitively.
 *
 * @param tokens - Tokens supported on a chain.
 * @param query - Token address or symbol.
 * @param chainKey - SODAX chain key, used in error messages.
 * @returns The matching token.
 */
export function findToken(tokens: SodaxToken[], query: string, chainKey: string): SodaxToken {
  const trimmed = query.trim();
  const isEvmAddress = /^0x[a-fA-F0-9]{40}$/.test(trimmed);

  const byAddress = tokens.find(token =>
    isEvmAddress
      ? token.address.toLowerCase() === trimmed.toLowerCase()
      : token.address === trimmed,
  );
  if (byAddress) {
    return byAddress;
  }

  const bySymbol = tokens.filter(token => token.symbol.toLowerCase() === trimmed.toLowerCase());
  if (bySymbol.length === 1) {
    return bySymbol[0];
  }
  if (bySymbol.length > 1) {
    throw new Error(
      `Symbol ${trimmed} matches ${bySymbol.length} tokens on ${chainKey}. Use the token address instead, e.g. ${bySymbol
        .slice(0, 2)
        .map(
          token =>
            `${displayText(token.symbol)} (${displayText(token.address, SODAX_MAX_IDENTIFIER_LENGTH)})`,
        )
        .join(" or ")}`,
    );
  }

  throw new Error(
    `Token ${trimmed} is not supported by SODAX on ${chainKey}. Use the get_supported_tokens action to list supported tokens`,
  );
}

/**
 * Whether the token is the chain's native asset.
 *
 * @param token - The token.
 * @returns True for the native asset.
 */
export function isNativeToken(token: SodaxToken): boolean {
  return token.address.toLowerCase() === SODAX_NATIVE_TOKEN_ADDRESS;
}

/**
 * Applies slippage to a quoted output amount.
 *
 * @param quotedAmount - Quoted output in the destination token's smallest unit.
 * @param slippageBps - Maximum slippage in basis points.
 * @returns The minimum acceptable output amount.
 */
export function applySlippage(quotedAmount: bigint, slippageBps: number): bigint {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 5000) {
    throw new Error(`slippageBps must be an integer between 0 and 5000, got ${slippageBps}`);
  }
  return (quotedAmount * BigInt(10_000 - slippageBps)) / 10_000n;
}

/**
 * Checks that an unsigned transaction from the SODAX API is sent from the wallet.
 *
 * @param tx - The unsigned transaction.
 * @param walletAddress - The agent wallet address.
 * @param label - Name of the transaction, used in error messages.
 */
export function assertTxFromWallet(tx: SodaxEvmTx, walletAddress: string, label: string): void {
  if (!tx?.to || !tx.data) {
    throw new Error(`SODAX API returned an incomplete ${label} transaction`);
  }
  // Anything else could end up quoted in a wallet error and so in the agent's context.
  if (!isAddress(tx.to, { strict: false }) || !isHex(tx.data)) {
    throw new Error(`SODAX API returned a malformed ${label} transaction`);
  }
  if (tx.value !== undefined && !/^\d+$/.test(String(tx.value))) {
    throw new Error(`SODAX API returned an invalid value for the ${label} transaction`);
  }
  if (tx.from && tx.from.toLowerCase() !== walletAddress.toLowerCase()) {
    throw new Error(`SODAX ${label} transaction is not from the wallet address ${walletAddress}`);
  }
}

/**
 * Gets the native value of a transaction built by the SODAX API.
 *
 * @param tx - The unsigned transaction.
 * @returns The value in wei.
 */
export function txValue(tx: SodaxEvmTx): bigint {
  return BigInt(tx.value || 0);
}

/**
 * Checks that an approval built by the SODAX API approves exactly the expected amount of the
 * input token to the contract that will receive the swap transaction, and sends no native value.
 *
 * @param tx - The unsigned approval transaction.
 * @param tokenAddress - The input token address.
 * @param spender - The `to` address of the create-intent transaction.
 * @param expectedAmount - The allowance the transaction must set.
 */
export function assertApprovalTx(
  tx: SodaxEvmTx,
  tokenAddress: string,
  spender: string,
  expectedAmount: bigint,
): void {
  if (txValue(tx) !== 0n) {
    throw new Error("SODAX approval transaction must not send native value");
  }
  if (tx.to.toLowerCase() !== tokenAddress.toLowerCase()) {
    throw new Error(
      `SODAX approval transaction does not target the token ${displayText(tokenAddress, SODAX_MAX_IDENTIFIER_LENGTH)}`,
    );
  }
  const decoded = decodeFunctionData({ abi: erc20Abi, data: tx.data as `0x${string}` });
  if (decoded.functionName !== "approve") {
    throw new Error("SODAX approval transaction is not an ERC20 approve call");
  }
  const [approvedSpender, approvedAmount] = decoded.args as readonly [string, bigint];
  if (approvedSpender.toLowerCase() !== spender.toLowerCase()) {
    throw new Error(
      `SODAX approval spender ${approvedSpender} does not match the swap contract ${spender}`,
    );
  }
  if (approvedAmount !== expectedAmount) {
    throw new Error(
      `SODAX approval amount ${approvedAmount} does not match the expected amount ${expectedAmount}`,
    );
  }
}
