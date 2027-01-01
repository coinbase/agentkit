import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { HOLOSOL_BASE_URL, HOLOSOL_FTL_URL, HolosolChain } from "./constants";
import {
  HolosolClaimSessionSchema,
  HolosolFtlMcpCallSchema,
  HolosolGetPricingSchema,
  HolosolRpcRequestSchema,
} from "./schemas";

/**
 * Configuration options for HolosolActionProvider.
 */
export interface HolosolActionProviderConfig {
  /** Base URL for Holosol SuperRPC (defaults to https://holosol.xyz). */
  baseUrl?: string;
  /** Base URL for FTL Composer MCP (defaults to https://ftl.holosol.xyz). */
  ftlUrl?: string;
  /** Optional default Zero-SDK session token from POST /x402/claim. */
  sessionToken?: string;
}

/**
 * Extract a readable message from an unknown error value.
 *
 * @param error - The thrown error value.
 * @returns Human-readable error message.
 */
function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * HolosolActionProvider provides zero-API-key multi-chain JSON-RPC actions over
 * Solana and 13 EVM chains via x402 v2 (https://holosol.xyz) plus hosted Solana
 * 37-DEX MCP tools via FTL Composer (https://ftl.holosol.xyz/mcp).
 */
export class HolosolActionProvider extends ActionProvider {
  private readonly baseUrl: string;
  private readonly ftlUrl: string;
  private readonly defaultSessionToken?: string;

  /**
   * Creates a new HolosolActionProvider instance.
   *
   * @param config - Optional base URL and default session token overrides.
   */
  constructor(config: HolosolActionProviderConfig = {}) {
    super("holosol", []);
    this.baseUrl = (config.baseUrl ?? process.env.HOLOSOL_BASE_URL ?? HOLOSOL_BASE_URL).replace(
      /\/+$/,
      "",
    );
    this.ftlUrl = (config.ftlUrl ?? process.env.HOLOSOL_FTL_URL ?? HOLOSOL_FTL_URL).replace(
      /\/+$/,
      "",
    );
    this.defaultSessionToken = config.sessionToken ?? process.env.HOLOSOL_SESSION_TOKEN;
  }

  /**
   * Executes a JSON-RPC 2.0 request against Solana or any of 13 supported EVM chains
   * on Holosol SuperRPC with zero API keys.
   *
   * @param args - Chain, JSON-RPC method, params, and optional session or payment header.
   * @returns JSON string with the RPC result or structured x402 v2 payment quote on HTTP 402.
   */
  @CreateAction({
    name: "rpc_request",
    description: `Execute a JSON-RPC 2.0 call on Solana or any of 13 EVM chains via Holosol SuperRPC with zero API keys.
Supports pay-per-call x402 v2 (Solana USDC / Base USDC via PayAI) or reusable prepaid session tokens (/s/<token>).

Inputs:
- chain: solana, ethereum, base, arbitrum, optimism, polygon, avalanche, bnb, monad, hyperevm, sei, xlayer, robinhood, or elysium (null defaults to solana)
- method: JSON-RPC 2.0 method name (e.g., getHealth, getSlot, eth_blockNumber)
- params: optional array or object of JSON-RPC parameters
- sessionToken: optional Zero-SDK session token minted via /x402/claim
- paymentSignature: optional x402 v2 PAYMENT-SIGNATURE header value`,
    schema: HolosolRpcRequestSchema,
  })
  async rpcRequest(args: z.infer<typeof HolosolRpcRequestSchema>): Promise<string> {
    try {
      const chain: HolosolChain = args.chain ?? "solana";
      const url = this.resolveRpcUrl(chain, args.sessionToken);
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json",
      };
      if (args.paymentSignature) {
        headers["PAYMENT-SIGNATURE"] = args.paymentSignature;
      }

      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: args.method,
          params: args.params ?? [],
        }),
      });

      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (response.status === 402) {
        return JSON.stringify({
          status: "payment_required",
          httpStatus: 402,
          endpoint: url,
          chain,
          paymentRequiredHeader: response.headers.get("PAYMENT-REQUIRED") ?? undefined,
          pricingUrl: `${this.baseUrl}/pricing`,
          quote: body,
        });
      }

      if (!response.ok) {
        return `Error calling Holosol RPC (${chain}): HTTP ${response.status} ${JSON.stringify(body).slice(0, 300)}`;
      }

      return JSON.stringify({
        status: "success",
        httpStatus: response.status,
        endpoint: url,
        chain,
        result: "result" in body ? body.result : body,
      });
    } catch (error: unknown) {
      return `Error calling Holosol RPC: ${getErrorMessage(error)}`;
    }
  }

  /**
   * Fetches live dynamic x402 v2 per-call pricing, prepaid USDC session packs,
   * and supported chains from Holosol SuperRPC.
   *
   * @param _args - Empty input object.
   * @returns JSON string with live Holosol pricing metadata.
   */
  @CreateAction({
    name: "get_pricing",
    description: `Fetch live dynamic break-even x402 v2 pricing, prepaid USDC API key packs (365-day sliding TTL), and supported chains from Holosol SuperRPC (free, no API key required).`,
    schema: HolosolGetPricingSchema,
  })
  async getPricing(_args: z.infer<typeof HolosolGetPricingSchema>): Promise<string> {
    try {
      const response = await fetch(`${this.baseUrl}/x402/pricing`, {
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        return `Error fetching Holosol pricing: HTTP ${response.status}`;
      }
      const data = await response.json();
      return JSON.stringify(data);
    } catch (error: unknown) {
      return `Error fetching Holosol pricing: ${getErrorMessage(error)}`;
    }
  }

  /**
   * Claims a confirmed on-chain deposit into a reusable multi-chain Zero-SDK
   * Holosol session URL (/s/<token> and /s/<token>/evm/<chain>).
   *
   * @param args - Chain and confirmed transaction signature or hash.
   * @returns JSON string with claimed session token and multi-chain endpoints.
   */
  @CreateAction({
    name: "claim_session",
    description: `Claim a confirmed on-chain USDC/SOL/ETH deposit on Holosol SuperRPC and receive a reusable multi-chain Zero-SDK session URL (/s/<token>) valid across Solana and 13 EVM chains.

Inputs:
- chain: chain where the deposit transaction was confirmed (e.g., solana or base)
- txSig: confirmed transaction signature or hash`,
    schema: HolosolClaimSessionSchema,
  })
  async claimSession(args: z.infer<typeof HolosolClaimSessionSchema>): Promise<string> {
    try {
      const response = await fetch(`${this.baseUrl}/x402/claim`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          chain: args.chain,
          txSig: args.txSig,
        }),
      });
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok) {
        return `Error claiming Holosol session: HTTP ${response.status} ${JSON.stringify(body).slice(0, 300)}`;
      }
      return JSON.stringify(body);
    } catch (error: unknown) {
      return `Error claiming Holosol session: ${getErrorMessage(error)}`;
    }
  }

  /**
   * Invokes a tool on the hosted FTL Composer Streamable HTTP MCP server
   * (https://ftl.holosol.xyz/mcp) for Solana 37-DEX discovery and atomic intercompose recipes.
   *
   * @param args - Tool name and optional JSON arguments object.
   * @returns JSON string with the MCP JSON-RPC response.
   */
  @CreateAction({
    name: "ftl_mcp_call",
    description: `Call a tool on the hosted FTL Composer Streamable HTTP MCP server (https://ftl.holosol.xyz/mcp) for Solana 37-DEX pool discovery, search, and atomic intercompose recipes.

Inputs:
- toolName: MCP tool name (e.g., ftl_intercompose_recipes, ftl_search_tools, ftl_list_programs)
- arguments: optional JSON arguments object for the tool`,
    schema: HolosolFtlMcpCallSchema,
  })
  async ftlMcpCall(args: z.infer<typeof HolosolFtlMcpCallSchema>): Promise<string> {
    try {
      const endpoint = `${this.ftlUrl}/mcp`;
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: args.toolName,
            arguments: args.arguments ?? {},
          },
        }),
      });

      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok && response.status !== 402) {
        return `Error calling FTL Composer MCP tool ${args.toolName}: HTTP ${response.status} ${JSON.stringify(body).slice(0, 300)}`;
      }

      return JSON.stringify({
        httpStatus: response.status,
        endpoint,
        toolName: args.toolName,
        response: body,
      });
    } catch (error: unknown) {
      return `Error calling FTL Composer MCP tool ${args.toolName}: ${getErrorMessage(error)}`;
    }
  }

  /**
   * Resolves the Holosol JSON-RPC endpoint URL for a chain and optional session token.
   *
   * @param chain - Target chain name (defaults to solana).
   * @param sessionToken - Optional Zero-SDK session token.
   * @returns Resolved HTTPS JSON-RPC URL.
   */
  resolveRpcUrl(chain: HolosolChain = "solana", sessionToken?: string | null): string {
    const token = sessionToken ?? this.defaultSessionToken;
    if (token) {
      return chain === "solana"
        ? `${this.baseUrl}/s/${encodeURIComponent(token)}`
        : `${this.baseUrl}/s/${encodeURIComponent(token)}/evm/${encodeURIComponent(chain)}`;
    }
    return chain === "solana"
      ? `${this.baseUrl}/rpc`
      : `${this.baseUrl}/evm/${encodeURIComponent(chain)}`;
  }

  /**
   * Holosol SuperRPC supports both EVM and Solana networks, so all networks are supported.
   *
   * @returns Always true.
   */
  supportsNetwork(): boolean {
    return true;
  }
}

/**
 * Factory function creating a new HolosolActionProvider instance.
 *
 * @param config - Optional Holosol configuration overrides.
 * @returns A new HolosolActionProvider instance.
 */
export const holosolActionProvider = (config: HolosolActionProviderConfig = {}) =>
  new HolosolActionProvider(config);
