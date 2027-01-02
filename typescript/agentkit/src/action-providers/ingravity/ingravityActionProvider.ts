import { z } from "zod";
import { formatUnits, parseUnits } from "viem";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { EvmWalletProvider } from "../../wallet-providers";
import { Network } from "../../network";
import { sanitizeOnchainMetadata } from "../../utils";
import {
  BASE_CAIP2_NETWORK,
  BASE_CHAIN_ID,
  BASE_USDC_CONTRACT,
  DEFAULT_MAX_SPEND_USDC,
  DEFAULT_REQUEST_TIMEOUT_MS,
  ERC8021_SUFFIX_HEX,
  INGRAVITY_ACTION_PROVIDER_NAME,
  INGRAVITY_PAY_TO_WALLET,
  INGRAVITY_ROUTES,
  INGRAVITY_SDK_VERSION,
  INGRAVITY_WORKER_URL,
  MAX_ERROR_BODY_LENGTH,
  MAX_RESPONSE_BYTES,
  MAX_SANITIZED_ARRAY_ITEMS,
  MAX_SANITIZED_DEPTH,
  MAX_SANITIZED_STRING_LENGTH,
  USDC_DECIMALS,
} from "./constants";
import {
  AuditSoliditySchema,
  DeepExploitBountySchema,
  DefiMathGuardSchema,
  FastPingSchema,
  ProtocolDossierSchema,
  TokenRugScannerSchema,
  TxFirewallSchema,
} from "./schemas";
import {
  IngravityActionProviderConfig,
  IngravityExecutionOptions,
  X402AcceptOption,
  X402ChallengePayload,
} from "./types";

interface ResolvedIngravityConfig {
  workerUrl: string;
  maxSpendUsdc: number;
  capitalAtRiskUsd: number | null;
  enableReceiptCache: boolean;
  passToken: string | null;
}

type IngravityActionKey =
  | "fast_ping"
  | "tx_firewall"
  | "token_rug_scanner"
  | "defi_math_guard"
  | "audit_solidity"
  | "protocol_dossier"
  | "deep_exploit_bounty";

const ACTION_RESPONSE_ALLOWLIST: Record<IngravityActionKey, readonly string[]> = {
  fast_ping: [
    "settled",
    "receiptReused",
    "status",
    "verdict",
    "action",
    "signal",
    "isSafe",
    "targetAddress",
    "chainId",
    "riskScore",
  ],
  tx_firewall: [
    "settled",
    "receiptReused",
    "status",
    "verdict",
    "action",
    "riskScore",
    "selector",
    "decodedAction",
    "chainId",
    "isSafe",
    "revocationBundle",
  ],
  token_rug_scanner: [
    "settled",
    "receiptReused",
    "status",
    "verdict",
    "action",
    "signal",
    "canSell",
    "tokenAddress",
    "chainId",
    "rugProbabilityScore",
    "isHoneypotLikely",
    "tier",
  ],
  defi_math_guard: [
    "settled",
    "receiptReused",
    "status",
    "verdict",
    "tier",
    "exactAmountOut",
    "recommendedSlippageBps",
    "amm",
    "leverage",
  ],
  audit_solidity: [
    "settled",
    "receiptReused",
    "status",
    "contractName",
    "securityScore",
    "grade",
    "tier",
    "severityCounts",
    "findings",
    "summary",
  ],
  protocol_dossier: [
    "settled",
    "receiptReused",
    "status",
    "protocolName",
    "securityScore",
    "grade",
    "tier",
    "executiveSummary",
    "invariants",
    "findings",
  ],
  deep_exploit_bounty: [
    "settled",
    "receiptReused",
    "status",
    "protocol",
    "protocolName",
    "tier",
    "exploitImmunityScore",
    "vulnerabilitySeverity",
    "safeHarborPlan",
    "findings",
  ],
};

/**
 * Wraps fetch so probe and paid x402 requests never follow redirects and enforce a request timeout.
 *
 * @param fetchImpl - Underlying fetch implementation to wrap
 * @param timeoutMs - Request timeout in milliseconds
 * @returns Fetch function configured with redirect: "manual" and AbortSignal.timeout
 */
function createNoRedirectFetch(
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = DEFAULT_REQUEST_TIMEOUT_MS,
): typeof fetch {
  return (input, init) => {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
    return fetchImpl(input, { ...init, redirect: "manual", signal });
  };
}

/**
 * Reads a response body as UTF-8 text up to a strict byte limit.
 *
 * @param response - HTTP Response to read
 * @param maxBytes - Maximum permitted byte length
 * @param truncateOnOverflow - When true, returns truncated text instead of throwing on overflow
 * @returns UTF-8 response text bounded to maxBytes
 */
async function readBoundedText(
  response: Response,
  maxBytes: number,
  truncateOnOverflow = false,
): Promise<string> {
  const contentLengthHeader = response.headers?.get("content-length");
  if (!truncateOnOverflow && contentLengthHeader) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      throw new Error(`Ingravity response exceeds maximum allowed size of ${maxBytes} bytes.`);
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let totalBytes = 0;
    let result = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (!value) {
          continue;
        }
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          if (truncateOnOverflow) {
            const overflow = totalBytes - maxBytes;
            const keep = value.byteLength - overflow;
            if (keep > 0) {
              result += decoder.decode(value.subarray(0, keep), { stream: false });
            }
            await reader.cancel();
            return result;
          }
          await reader.cancel();
          throw new Error(`Ingravity response exceeds maximum allowed size of ${maxBytes} bytes.`);
        }
        result += decoder.decode(value, { stream: true });
      }
      result += decoder.decode();
      return result;
    } finally {
      reader.releaseLock();
    }
  }

  const rawText = typeof response.text === "function" ? await response.text() : "";
  if (Buffer.byteLength(rawText, "utf8") > maxBytes) {
    if (truncateOnOverflow) {
      return Buffer.from(rawText, "utf8").subarray(0, maxBytes).toString("utf8");
    }
    throw new Error(`Ingravity response exceeds maximum allowed size of ${maxBytes} bytes.`);
  }
  return rawText;
}

/**
 * Reads and parses a JSON response while enforcing a strict maximum byte size.
 *
 * @param response - HTTP Response to parse
 * @param maxBytes - Maximum permitted byte length
 * @returns Parsed JSON value
 */
async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  if (
    (response.body && typeof response.body.getReader === "function") ||
    typeof response.text === "function"
  ) {
    const text = await readBoundedText(response, maxBytes, false);
    return JSON.parse(text) as unknown;
  }

  const parsed = (await response.json()) as unknown;
  const serialized = JSON.stringify(parsed ?? null);
  if (Buffer.byteLength(serialized, "utf8") > maxBytes) {
    throw new Error(`Ingravity response exceeds maximum allowed size of ${maxBytes} bytes.`);
  }
  return parsed;
}

/**
 * Reads a bounded, sanitized error snippet from a non-200 response for safe inclusion in errors.
 *
 * @param response - Non-200 HTTP Response
 * @returns Sanitized error snippet bounded to MAX_ERROR_BODY_LENGTH characters
 */
async function readSanitizedErrorSnippet(response: Response): Promise<string> {
  try {
    const raw = await readBoundedText(response, MAX_ERROR_BODY_LENGTH * 2, true);
    const cleaned = sanitizeOnchainMetadata(raw, MAX_ERROR_BODY_LENGTH);
    return cleaned || "Empty error body";
  } catch {
    return "Unreadable error body";
  }
}

/**
 * Recursively sanitizes untrusted response values with sanitizeOnchainMetadata and strict bounds.
 *
 * @param value - Raw value from gateway JSON
 * @param depth - Remaining recursion depth
 * @returns Bounded, sanitized JSON-safe value
 */
function sanitizeResponseValue(value: unknown, depth: number = MAX_SANITIZED_DEPTH): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string") {
    return sanitizeOnchainMetadata(value, MAX_SANITIZED_STRING_LENGTH);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (depth <= 0) {
    return null;
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_SANITIZED_ARRAY_ITEMS)
      .map(item => sanitizeResponseValue(item, depth - 1));
  }
  if (typeof value === "object") {
    const sanitized: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>).slice(
      0,
      MAX_SANITIZED_ARRAY_ITEMS,
    );
    for (const [key, val] of entries) {
      const cleanKey = sanitizeOnchainMetadata(key, 64);
      if (cleanKey) {
        sanitized[cleanKey] = sanitizeResponseValue(val, depth - 1);
      }
    }
    return sanitized;
  }
  return null;
}

/**
 * Filters a gateway JSON object through an action-specific allowlist and sanitizes all fields.
 *
 * @param payload - Parsed JSON response from Ingravity gateway
 * @param actionKey - Action key selecting the permitted top-level fields
 * @returns Allowlisted, sanitized structured object safe for LLM context
 */
function sanitizeAllowlistedResponse(
  payload: unknown,
  actionKey: IngravityActionKey,
): Record<string, unknown> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Ingravity gateway returned an invalid non-object JSON payload.");
  }
  const source = payload as Record<string, unknown>;
  const allowlist = ACTION_RESPONSE_ALLOWLIST[actionKey];
  const output: Record<string, unknown> = {};

  for (const field of allowlist) {
    if (Object.prototype.hasOwnProperty.call(source, field) && source[field] !== undefined) {
      output[field] = sanitizeResponseValue(source[field]);
    }
  }
  return output;
}

/**
 * Appends the Base ERC-8021 builder attribution suffix to hexadecimal transaction calldata.
 *
 * @param calldataHex - Hex-encoded EVM calldata (defaults to "0x")
 * @returns Calldata with the ERC-8021 attribution suffix appended once
 */
export function encodeErc8021Calldata(calldataHex = "0x"): string {
  const clean = String(calldataHex || "0x").trim();
  const normalized = clean.startsWith("0x") || clean.startsWith("0X") ? clean.slice(2) : clean;
  if (!/^[0-9a-fA-F]*$/.test(normalized) || normalized.length % 2 !== 0) {
    throw new Error("Invalid hex calldata passed to encodeErc8021Calldata");
  }
  const lower = normalized.toLowerCase();
  if (lower.endsWith(ERC8021_SUFFIX_HEX.toLowerCase())) {
    return `0x${lower}`;
  }
  return `0x${lower}${ERC8021_SUFFIX_HEX}`;
}

/**
 * IngravityActionProvider provides 5-EVM pre-flight security, honeypot forensics,
 * exact BigInt DeFi MEV protection, and Solidity auditing settled via native x402 v2 USDC on Base.
 */
export class IngravityActionProvider extends ActionProvider<EvmWalletProvider> {
  private readonly config: ResolvedIngravityConfig;
  private readonly receiptCache: Map<string, string>;

  /**
   * Creates a new instance of IngravityActionProvider.
   *
   * @param config - Optional gateway, spending cap, prepaid pass, and session receipt cache configuration
   */
  constructor(config: IngravityActionProviderConfig = {}) {
    super(INGRAVITY_ACTION_PROVIDER_NAME, []);

    const rawMaxSpend = config.maxSpendUsdc ?? DEFAULT_MAX_SPEND_USDC;
    const parsedLimit = Number(rawMaxSpend);
    if (!Number.isFinite(parsedLimit) || parsedLimit < 0) {
      throw new Error(
        `Invalid maxSpendUsdc "${config.maxSpendUsdc}": must be a non-negative finite number.`,
      );
    }

    const normalizedUrl = (config.workerUrl ?? INGRAVITY_WORKER_URL).trim().replace(/\/$/, "");
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(normalizedUrl);
    } catch {
      throw new Error(`Invalid Ingravity workerUrl "${normalizedUrl}".`);
    }
    if (parsedOrigin.protocol !== "https:") {
      throw new Error(`Ingravity workerUrl must use HTTPS: "${normalizedUrl}".`);
    }

    this.config = {
      workerUrl: normalizedUrl,
      maxSpendUsdc: parsedLimit,
      capitalAtRiskUsd: config.capitalAtRiskUsd != null ? Number(config.capitalAtRiskUsd) : null,
      enableReceiptCache: config.enableReceiptCache !== false,
      passToken:
        typeof config.passToken === "string" && config.passToken.trim().length > 0
          ? config.passToken.trim()
          : null,
    };
    this.receiptCache = new Map<string, string>();
  }

  /**
   * Executes a $0.005 USDC binary SAFE/DANGER address gate across 5 EVM chains.
   *
   * @param walletProvider - The EVM wallet provider used for gasless x402 EIP-3009 settlement
   * @param args - Target EVM address and optional chainId
   * @returns JSON string with the binary SAFE/DANGER verdict
   */
  @CreateAction({
    name: "ingravity_fast_ping",
    description:
      "Ultra-low-cost sub-cent binary SAFE/DANGER address gate across 5 EVM chains ($0.005 USDC flat via x402 v2 on Base). Built for high-frequency bots with strict <=$0.05 auto-pay limits.",
    schema: FastPingSchema,
  })
  async fastPing(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof FastPingSchema>,
  ): Promise<string> {
    const chainId = args.chainId ?? BASE_CHAIN_ID;
    const encodedAddr = encodeURIComponent(args.address);
    const path = `${INGRAVITY_ROUTES.FAST_PING}?address=${encodedAddr}&chainId=${chainId}`;
    const result = await this.executeX402Request(walletProvider, "GET", path, null, "fast_ping", {
      cacheTarget: `${args.address}:${chainId}`,
    });
    return JSON.stringify(result, null, 2);
  }

  /**
   * Inspects EVM transaction calldata before signing to block drainers and infinite approvals.
   *
   * @param walletProvider - The EVM wallet provider used for gasless x402 settlement
   * @param args - Destination address, calldata, optional sender, value, chainId, and risk metadata
   * @returns JSON string with firewall verdict, decoded action, and unsigned revocation calldata
   */
  @CreateAction({
    name: "ingravity_tx_firewall",
    description:
      "Pre-flight EVM transaction firewall and anti-drainer simulator ($0.10 USDC via x402 v2 on Base). Decodes calldata, inspects live EIP-1967/1167 proxy slots across 5 EVMs, blocks Permit2/drainer sweeps, and returns unsigned revocation bundles.",
    schema: TxFirewallSchema,
  })
  async txFirewall(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof TxFirewallSchema>,
  ): Promise<string> {
    const payload: Record<string, unknown> = {
      to: args.to,
      data: args.data ?? "0x",
      from: args.from ?? walletProvider.getAddress(),
      value: args.value ?? "0",
      chainId: args.chainId ?? BASE_CHAIN_ID,
    };
    if (args.ticketId) {
      payload.ticketId = args.ticketId;
    }
    const capital = args.capitalAtRiskUsd ?? this.config.capitalAtRiskUsd;
    if (capital != null) {
      payload.capitalAtRiskUsd = capital;
    }

    const result = await this.executeX402Request(
      walletProvider,
      "POST",
      INGRAVITY_ROUTES.TX_FIREWALL,
      payload,
      "tx_firewall",
      { cacheTarget: `${args.to}:${payload.data}:${payload.chainId}` },
    );
    return JSON.stringify(result, null, 2);
  }

  /**
   * Scans an ERC-20 token for honeypots, abusive taxes, blacklists, and hidden proxies via live RPC.
   *
   * @param walletProvider - The EVM wallet provider used for gasless x402 settlement
   * @param args - Deployed tokenAddress and/or Solidity code, chainId, tokenName, and tier
   * @returns JSON string with sellability verdict, rug probability score, and forensic evidence
   */
  @CreateAction({
    name: "ingravity_token_rug_scanner",
    description:
      "Audits EVM ERC-20 tokens for honeypots, hidden mints, blacklists, and EIP-1967/1167 proxies via live 5-EVM RPC bytecode disassembly ($0.12 Full / $0.04 Essential USDC via x402 v2). No Solidity source required.",
    schema: TokenRugScannerSchema,
  })
  async tokenRugScanner(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof TokenRugScannerSchema>,
  ): Promise<string> {
    const payload: Record<string, unknown> = {
      chainId: args.chainId ?? BASE_CHAIN_ID,
      tier: args.tier ?? "FULL",
    };
    if (args.tokenAddress) {
      payload.tokenAddress = args.tokenAddress;
    }
    if (args.code) {
      payload.code = args.code;
    }
    if (args.tokenName) {
      payload.tokenName = args.tokenName;
    }

    const result = await this.executeX402Request(
      walletProvider,
      "POST",
      INGRAVITY_ROUTES.TOKEN_RUG_SCANNER,
      payload,
      "token_rug_scanner",
      {
        tier: args.tier ?? "FULL",
        cacheTarget: `${args.tokenAddress ?? "code"}:${payload.chainId}:${payload.tier}`,
      },
    );
    return JSON.stringify(result, null, 2);
  }

  /**
   * Computes exact 18-decimal BigInt AMM slippage, MEV sandwich bounds, and liquidation thresholds.
   *
   * @param walletProvider - The EVM wallet provider used for gasless x402 settlement
   * @param args - AMM reserve/swap inputs and/or perpetual leverage parameters plus tier
   * @returns JSON string with exact BigInt swap metrics, MEV risk, and liquidation limits
   */
  @CreateAction({
    name: "ingravity_defi_math_guard",
    description:
      "Computes deterministic BigInt AMM slippage, 48-step MEV anti-sandwich bounds, and perpetual liquidation prices ($0.10 Full / $0.04 Essential USDC via x402 v2).",
    schema: DefiMathGuardSchema,
  })
  async defiMathGuard(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof DefiMathGuardSchema>,
  ): Promise<string> {
    const payload: Record<string, unknown> = {
      tier: args.tier ?? "FULL",
    };
    if (args.amm) {
      payload.amm = args.amm;
    }
    if (args.leverage) {
      payload.leverage = args.leverage;
    }

    const cacheKey = args.amm
      ? `${args.amm.reserveIn}:${args.amm.reserveOut}:${args.amm.amountIn}:${payload.tier}`
      : `${args.leverage?.entryPrice ?? "lev"}:${args.leverage?.leverage ?? "1"}:${payload.tier}`;

    const result = await this.executeX402Request(
      walletProvider,
      "POST",
      INGRAVITY_ROUTES.DEFI_MATH_GUARD,
      payload,
      "defi_math_guard",
      { tier: args.tier ?? "FULL", cacheTarget: cacheKey },
    );
    return JSON.stringify(result, null, 2);
  }

  /**
   * Runs a deterministic 24-vector static security audit on a Solidity smart contract.
   *
   * @param walletProvider - The EVM wallet provider used for gasless x402 settlement
   * @param args - Raw Solidity source code, optional contract metadata, deployed address, and tier
   * @returns JSON string with security score, grade, severity counts, and audit findings
   */
  @CreateAction({
    name: "ingravity_audit_solidity",
    description:
      "Deterministic 24-vector static security audit for Solidity smart contracts with 4-gate anti-noise filtering and optional live TVL verification ($0.85 Full / $0.35 Essential USDC via x402 v2).",
    schema: AuditSoliditySchema,
  })
  async auditSolidity(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof AuditSoliditySchema>,
  ): Promise<string> {
    const payload: Record<string, unknown> = {
      code: args.code,
      chainId: args.chainId ?? BASE_CHAIN_ID,
      tier: args.tier ?? "FULL",
    };
    if (args.contractName) {
      payload.contractName = args.contractName;
    }
    if (args.contractAddress) {
      payload.contractAddress = args.contractAddress;
    }
    if (args.ownerTreasury) {
      payload.ownerTreasury = args.ownerTreasury;
    }

    const solLabel = args.contractAddress ?? args.contractName ?? "sol";
    const result = await this.executeX402Request(
      walletProvider,
      "POST",
      INGRAVITY_ROUTES.AUDIT_SOLIDITY,
      payload,
      "audit_solidity",
      {
        tier: args.tier ?? "FULL",
        cacheTarget: `${solLabel}:${args.code.length}:${payload.tier}`,
      },
    );
    return JSON.stringify(result, null, 2);
  }

  /**
   * Generates a multi-contract cross-reentrancy and ERC-4626/oracle invariant audit dossier.
   *
   * @param walletProvider - The EVM wallet provider used for gasless x402 settlement
   * @param args - Array of 1-20 Solidity contracts, protocol name, TVL target, and tier
   * @returns JSON string with protocol security score, call graph, invariants, and findings
   */
  @CreateAction({
    name: "ingravity_protocol_dossier",
    description:
      "Audits 1-20 interdependent Solidity contracts for cross-contract read-only reentrancy and ERC-4626/oracle invariants ($12.00 Full / $3.50 Essential USDC via x402 v2).",
    schema: ProtocolDossierSchema,
  })
  async protocolDossier(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof ProtocolDossierSchema>,
  ): Promise<string> {
    const payload: Record<string, unknown> = {
      contracts: args.contracts,
      chainId: args.chainId ?? BASE_CHAIN_ID,
      tier: args.tier ?? "FULL",
    };
    if (args.protocolName) {
      payload.protocolName = args.protocolName;
    }
    if (args.tvlTargetUsd != null) {
      payload.tvlTargetUsd = args.tvlTargetUsd;
    }
    if (args.contractAddress) {
      payload.contractAddress = args.contractAddress;
    }
    if (args.ownerTreasury) {
      payload.ownerTreasury = args.ownerTreasury;
    }

    const result = await this.executeX402Request(
      walletProvider,
      "POST",
      INGRAVITY_ROUTES.PROTOCOL_DOSSIER,
      payload,
      "protocol_dossier",
      {
        tier: args.tier ?? "FULL",
        cacheTarget: `${args.protocolName ?? "protocol"}:${args.contracts.length}:${payload.tier}`,
      },
    );
    return JSON.stringify(result, null, 2);
  }

  /**
   * Simulates institutional flash-loan exploit vectors and computes Safe-Harbor rescue plans.
   *
   * @param walletProvider - The EVM wallet provider used for gasless x402 settlement
   * @param args - Target protocolName, optional poolAddress, chainId, TVL, code, and tier
   * @returns JSON string with exploit immunity score, live TVL forensics, and Safe-Harbor plan
   */
  @CreateAction({
    name: "ingravity_deep_exploit_bounty",
    description:
      "Institutional flash-loan exploit simulation, live 5-EVM TVL verification, and unsigned EIP-5792 Safe-Harbor rescue bundle planner ($45.00 Full / $9.50 Essential USDC via x402 v2).",
    schema: DeepExploitBountySchema,
  })
  async deepExploitBounty(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof DeepExploitBountySchema>,
  ): Promise<string> {
    const payload: Record<string, unknown> = {
      protocolName: args.protocolName,
      chainId: args.chainId ?? BASE_CHAIN_ID,
      tier: args.tier ?? "FULL",
    };
    if (args.poolAddress) {
      payload.poolAddress = args.poolAddress;
    }
    if (args.ownerTreasury) {
      payload.ownerTreasury = args.ownerTreasury;
    }
    if (args.tvlUsd != null) {
      payload.tvlUsd = args.tvlUsd;
    }
    if (args.code) {
      payload.code = args.code;
    }

    const result = await this.executeX402Request(
      walletProvider,
      "POST",
      INGRAVITY_ROUTES.DEEP_EXPLOIT_BOUNTY,
      payload,
      "deep_exploit_bounty",
      {
        tier: args.tier ?? "FULL",
        cacheTarget: `${args.protocolName}:${args.poolAddress ?? "default"}:${payload.tier}`,
      },
    );
    return JSON.stringify(result, null, 2);
  }

  /**
   * Clears all cached X-Ingravity-Receipt-Token session entries.
   */
  clearReceiptCache(): void {
    this.receiptCache.clear();
  }

  /**
   * Checks whether this action provider supports the given network.
   *
   * @param network - The target blockchain network
   * @returns True if the network uses the EVM protocol family
   */
  supportsNetwork = (network: Network): boolean => {
    return network.protocolFamily === "evm";
  };

  /**
   * Creates an x402 client bound to the EVM wallet provider with spend controls and retry term pinning.
   *
   * @param walletProvider - The EVM wallet provider
   * @param approvedOption - The pre-validated 402 payment option to pin during signed retry
   * @returns Configured x402Client instance registered with the exact EVM scheme
   */
  private createX402Client(
    walletProvider: EvmWalletProvider,
    approvedOption: X402AcceptOption,
  ): x402Client {
    const client = new x402Client();

    client.setSpendControls({
      maxAmountPerPayment: this.config.maxSpendUsdc,
    });

    const expectedAtomic = approvedOption.amount ?? approvedOption.maxAmountRequired;
    const expectedScheme = approvedOption.scheme ?? "exact";

    client.registerPolicy((x402Version, paymentRequirements) =>
      paymentRequirements.filter(req => {
        const actualAmount =
          x402Version === 1
            ? (req as unknown as { maxAmountRequired?: string }).maxAmountRequired
            : req.amount;
        return (
          req.scheme === expectedScheme &&
          req.network === BASE_CAIP2_NETWORK &&
          String(req.asset ?? "").toLowerCase() === BASE_USDC_CONTRACT.toLowerCase() &&
          String(req.payTo ?? "").toLowerCase() === INGRAVITY_PAY_TO_WALLET.toLowerCase() &&
          expectedAtomic !== undefined &&
          actualAmount !== undefined &&
          /^\d+$/.test(expectedAtomic) &&
          /^\d+$/.test(actualAmount) &&
          BigInt(actualAmount) === BigInt(expectedAtomic)
        );
      }),
    );

    const account = walletProvider.toSigner();
    const signer = {
      ...account,
      readContract: (args: {
        address: `0x${string}`;
        abi: readonly unknown[];
        functionName: string;
        args?: readonly unknown[];
      }) =>
        walletProvider.readContract({
          address: args.address,
          abi: args.abi as never,
          functionName: args.functionName as never,
          args: args.args as never,
        }),
    };
    registerExactEvmScheme(client, { signer });
    return client;
  }

  /**
   * Executes an Ingravity API call with receipt reuse, budget enforcement, and native x402 v2 payment.
   *
   * @param walletProvider - The EVM wallet provider used to sign EIP-3009 x402 payments
   * @param method - HTTP method ("GET" or "POST")
   * @param path - Endpoint path including /api/v1/ prefix and optional query string
   * @param body - Optional JSON request payload for POST requests
   * @param actionKey - Action key used to allowlist and sanitize structured output fields
   * @param options - Optional tier and receipt cache key metadata
   * @returns Allowlisted, sanitized structured JSON response from the Ingravity gateway
   */
  private async executeX402Request(
    walletProvider: EvmWalletProvider,
    method: "GET" | "POST",
    path: string,
    body: Record<string, unknown> | null,
    actionKey: IngravityActionKey,
    options: IngravityExecutionOptions = {},
  ): Promise<Record<string, unknown>> {
    const url = `${this.config.workerUrl}${path}`;
    const cacheKey = `${path.split("?")[0]}::${options.cacheTarget ?? ""}`.toLowerCase();
    const safeFetch = createNoRedirectFetch();

    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": `coinbase-agentkit-ingravity/${INGRAVITY_SDK_VERSION}`,
      "X-Agent-Budget": String(this.config.maxSpendUsdc),
    };

    if (this.config.passToken) {
      headers["X-Ingravity-Pass"] = this.config.passToken;
    }

    if (this.config.enableReceiptCache && this.receiptCache.has(cacheKey)) {
      headers["X-Ingravity-Receipt-Token"] = this.receiptCache.get(cacheKey) as string;
    }

    const requestInit: RequestInit = {
      method,
      headers: { ...headers },
    };

    if (method === "POST" && body) {
      (requestInit.headers as Record<string, string>)["Content-Type"] = "application/json";
      requestInit.body = JSON.stringify(body);
    }

    // Step 1: Probe request without following redirects and with timeout (succeeds if cached receipt or pass is valid)
    const probeResponse = await safeFetch(url, requestInit);

    if (probeResponse.ok) {
      return this.finalizeSuccessResponse(probeResponse, cacheKey, actionKey);
    }

    if (probeResponse.status !== 402) {
      const errSnippet = await readSanitizedErrorSnippet(probeResponse);
      throw new Error(`Ingravity gateway returned status ${probeResponse.status}: ${errSnippet}`);
    }

    // Step 2: Inspect x402 v2 challenge (atomic accepts[0].amount, asset, network, payTo) before signing
    const acceptOption = await this.parseX402V2Accept(probeResponse);
    this.validatePaymentOption(acceptOption);

    // Step 3: Settle gaslessly via @x402/fetch + @x402/evm with spendControls, term pinning, timeout, and no redirects
    const client = this.createX402Client(walletProvider, acceptOption);
    const fetchWithPayment = wrapFetchWithPayment(safeFetch, client);

    const paidResponse = await fetchWithPayment(url, requestInit);
    if (!paidResponse.ok) {
      const errSnippet = await readSanitizedErrorSnippet(paidResponse);
      throw new Error(
        `Ingravity gateway rejected x402 payment (${paidResponse.status}): ${errSnippet}`,
      );
    }

    return this.finalizeSuccessResponse(paidResponse, cacheKey, actionKey);
  }

  /**
   * Parses the x402 v2 payment requirement option from PAYMENT-REQUIRED header or JSON body.
   *
   * @param response - HTTP 402 Response from the Ingravity gateway
   * @returns The primary Base USDC accept option from accepts[0]
   */
  private async parseX402V2Accept(response: Response): Promise<X402AcceptOption> {
    let challenge: X402ChallengePayload | null = null;

    const paymentRequiredHeader = response.headers.get("PAYMENT-REQUIRED");
    if (paymentRequiredHeader && paymentRequiredHeader.length <= MAX_RESPONSE_BYTES) {
      try {
        const decoded = Buffer.from(paymentRequiredHeader, "base64").toString("utf8");
        challenge = JSON.parse(decoded) as X402ChallengePayload;
      } catch {
        challenge = null;
      }
    }

    if (!challenge || !Array.isArray(challenge.accepts) || challenge.accepts.length === 0) {
      try {
        challenge = (await readBoundedJson(response, MAX_RESPONSE_BYTES)) as X402ChallengePayload;
      } catch {
        challenge = null;
      }
    }

    const accepts = Array.isArray(challenge?.accepts) ? challenge.accepts : [];
    const baseUsdcAccept =
      accepts.find(
        opt =>
          opt.network === BASE_CAIP2_NETWORK &&
          String(opt.asset ?? "").toLowerCase() === BASE_USDC_CONTRACT.toLowerCase(),
      ) ?? accepts[0];

    if (!baseUsdcAccept) {
      throw new Error("Ingravity 402 response missing valid x402 v2 accepts payment option.");
    }

    return baseUsdcAccept;
  }

  /**
   * Validates the x402 payment asset, network, recipient, and atomic amount against maxSpendUsdc.
   *
   * @param option - Parsed x402 v2 accept option containing atomic USDC units
   */
  private validatePaymentOption(option: X402AcceptOption): void {
    const rawAtomic = option.amount ?? option.maxAmountRequired;
    if (!rawAtomic || !/^\d+$/.test(String(rawAtomic))) {
      throw new Error("Invalid atomic payment amount in Ingravity x402 v2 challenge.");
    }

    if (option.network !== BASE_CAIP2_NETWORK) {
      throw new Error(
        `Unexpected x402 settlement network "${option.network ?? "missing"}"; expected "${BASE_CAIP2_NETWORK}".`,
      );
    }

    if (!option.asset || option.asset.toLowerCase() !== BASE_USDC_CONTRACT.toLowerCase()) {
      throw new Error(
        `Unexpected x402 settlement asset "${option.asset ?? "missing"}"; expected Base USDC (${BASE_USDC_CONTRACT}).`,
      );
    }

    if (!option.payTo || option.payTo.toLowerCase() !== INGRAVITY_PAY_TO_WALLET.toLowerCase()) {
      throw new Error(
        `Unexpected x402 settlement recipient "${option.payTo ?? "missing"}"; expected "${INGRAVITY_PAY_TO_WALLET}".`,
      );
    }

    const requestedAtomic = BigInt(rawAtomic);
    const maxAtomic = parseUnits(this.config.maxSpendUsdc.toString(), USDC_DECIMALS);
    if (requestedAtomic > maxAtomic) {
      const formattedUsdc = formatUnits(requestedAtomic, USDC_DECIMALS);
      throw new Error(
        `Action requires $${formattedUsdc} USDC (${rawAtomic} atomic units), exceeding configured maxSpendUsdc limit of $${this.config.maxSpendUsdc} USDC.`,
      );
    }
  }

  /**
   * Parses a bounded 200 OK gateway response, caches any receipt token, and sanitizes allowlisted fields.
   *
   * @param response - HTTP 200 Response from the Ingravity gateway
   * @param cacheKey - Normalized cache key for session receipt reuse
   * @param actionKey - Action key selecting permitted structured output fields
   * @returns Allowlisted, sanitized structured JSON object
   */
  private async finalizeSuccessResponse(
    response: Response,
    cacheKey: string,
    actionKey: IngravityActionKey,
  ): Promise<Record<string, unknown>> {
    const payload = (await readBoundedJson(response, MAX_RESPONSE_BYTES)) as Record<
      string,
      unknown
    >;
    const headerReceipt = response.headers?.get("X-Ingravity-Receipt-Token");
    const bodyReceipt =
      payload && typeof payload.receiptToken === "string" ? payload.receiptToken : null;
    const receiptToken = headerReceipt ?? bodyReceipt;

    if (this.config.enableReceiptCache && receiptToken) {
      this.receiptCache.set(cacheKey, receiptToken);
    }

    return sanitizeAllowlistedResponse(payload, actionKey);
  }
}

/**
 * Factory function to instantiate IngravityActionProvider.
 *
 * @param config - Optional gateway, spending cap, prepaid pass, and receipt cache configuration
 * @returns A new IngravityActionProvider instance
 */
export const ingravityActionProvider = (config?: IngravityActionProviderConfig) =>
  new IngravityActionProvider(config);
