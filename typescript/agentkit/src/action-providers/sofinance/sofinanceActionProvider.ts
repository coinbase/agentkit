import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { SOFINANCE_MCP_HEADERS, SOFINANCE_MCP_URL } from "./constants";
import { ListBaseStockPoolsSchema, SuggestRangeSchema } from "./schemas";

interface McpContentItem {
  type: string;
  text?: string;
}

interface McpRpcResponse {
  jsonrpc: string;
  id: number | string | null;
  result?: {
    content?: McpContentItem[];
    isError?: boolean;
  };
  error?: {
    code: number;
    message: string;
  };
}

/**
 * Configuration options for SoFinanceActionProvider.
 */
export interface SoFinanceActionProviderConfig {
  /**
   * Optional override for the SoFinance Streamable HTTP MCP endpoint.
   * Defaults to https://sofinancelab.xyz/api/mcp.
   */
  mcpUrl?: string;
}

/**
 * SoFinanceActionProvider is a read-only action provider for querying Coinbase
 * tokenized-stock liquidity pools on Base mainnet via SoFinance's public MCP endpoint.
 *
 * Requires no private key, no wallet signing, and no authentication token.
 * Fees not guaranteed.
 */
export class SoFinanceActionProvider extends ActionProvider {
  private readonly mcpUrl: string;
  private requestId = 1;

  /**
   * Constructor for the SoFinanceActionProvider class.
   *
   * @param config - Optional configuration overrides
   */
  constructor(config: SoFinanceActionProviderConfig = {}) {
    super("sofinance", []);
    this.mcpUrl = config.mcpUrl ?? SOFINANCE_MCP_URL;
  }

  /**
   * Lists Coinbase tokenized-stock liquidity pools on Base mainnet.
   *
   * @param args - Optional ticker and minimum TVL filters
   * @returns JSON string describing matching Base tokenized-stock pools or an error message
   */
  @CreateAction({
    name: "list_base_stock_pools",
    description: `List Coinbase tokenized-stock liquidity pools on Base mainnet (Aerodrome Slipstream and Uniswap v4) quoted in USDC, USDT, WETH, ETH, or cbBTC via SoFinance.

Inputs:
- token: Optional ticker filter, e.g. NVDAc or wdcc (case-insensitive, including BRK.Bc)
- minTvlUsd: Minimum pool TVL in USD (default 1000)

Important notes:
- Read-only; requires no wallet, no private key, and no API token
- Returns pool token, venue, pool id, TVL, 24h volume, and on-chain verification status
- Fees not guaranteed`,
    schema: ListBaseStockPoolsSchema,
  })
  async listBaseStockPools(args: z.infer<typeof ListBaseStockPoolsSchema>): Promise<string> {
    try {
      return await this.callMcpTool("list_base_stock_pools", {
        token: args.token,
        minTvlUsd: args.minTvlUsd,
      });
    } catch (error: unknown) {
      return `Error listing Base stock pools from SoFinance: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  /**
   * Suggests Tight, Standard, and Wide price ranges for a verified Base stock pool
   * based on cached hourly US-session closes.
   *
   * @param args - Pool identifier or ticker, optional window ('7d' or '30d'), and optional custom bounds
   * @returns JSON string with suggested price ranges and historical coverage, or an error message
   */
  @CreateAction({
    name: "suggest_range",
    description: `Suggest a liquidity price range for a verified Coinbase tokenized-stock pool on Base mainnet from cached hourly closes via SoFinance.

Inputs:
- poolId: Pool address, 32-byte Uniswap v4 pool id, or stock ticker such as NVDAc
- window: Optional hourly-close window ('7d' or '30d', default '7d')
- priceMin: Optional custom lower price (quote per 1 base, set together with priceMax)
- priceMax: Optional custom upper price (quote per 1 base, set together with priceMin)

Important notes:
- Tight, Standard, and Wide presets cover 50%, 80%, and 95% of US-session closes over the selected window
- Read-only; requires no wallet, no private key, and no API token
- Historical range coverage is an estimate, not a promise of future fees; fees not guaranteed`,
    schema: SuggestRangeSchema,
  })
  async suggestRange(args: z.infer<typeof SuggestRangeSchema>): Promise<string> {
    try {
      return await this.callMcpTool("suggest_range", {
        poolId: args.poolId,
        window: args.window,
        priceMin: args.priceMin,
        priceMax: args.priceMax,
      });
    } catch (error: unknown) {
      return `Error suggesting range from SoFinance: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  /**
   * Checks whether this action provider supports the given network.
   * SoFinance read-only queries are pure HTTP calls and do not require wallet signing.
   *
   * @returns True for all networks
   */
  supportsNetwork(): boolean {
    return true;
  }

  /**
   * Sends a read-only JSON-RPC 2.0 tools/call request to the SoFinance MCP server.
   *
   * @param name - The MCP tool name
   * @param args - Tool arguments with null/undefined fields omitted
   * @returns The text payload returned by the MCP server
   */
  private async callMcpTool(name: string, args: Record<string, unknown>): Promise<string> {
    const cleanedArgs: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(args)) {
      if (value !== null && value !== undefined) {
        cleanedArgs[key] = value;
      }
    }

    const response = await fetch(this.mcpUrl, {
      method: "POST",
      headers: SOFINANCE_MCP_HEADERS,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: this.requestId++,
        method: "tools/call",
        params: {
          name,
          arguments: cleanedArgs,
        },
      }),
    });

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    const payload = (await response.json()) as McpRpcResponse;

    if (payload.error) {
      throw new Error(`MCP error (${payload.error.code}): ${payload.error.message}`);
    }

    const text = (payload.result?.content ?? [])
      .filter((item): item is McpContentItem & { text: string } => typeof item.text === "string")
      .map(item => item.text)
      .join("\n");

    if (payload.result?.isError) {
      throw new Error(text || "SoFinance MCP tool returned an error");
    }

    return text || JSON.stringify(payload.result ?? {});
  }
}

/**
 * Creates a new instance of the SoFinance read-only action provider.
 *
 * @param config - Optional configuration overrides
 * @returns A new SoFinanceActionProvider instance
 */
export const sofinanceActionProvider = (config?: SoFinanceActionProviderConfig) =>
  new SoFinanceActionProvider(config);
