import { z } from "zod";

/**
 * Configuration options for IafriActionProvider.
 */
export interface IafriConfig {
  /**
   * Base URL for the iAfri x402 API.
   * Default: "https://x402.iafri.com"
   */
  baseUrl?: string;

  /**
   * Maximum payment per request in USDC whole units.
   * Default: 0.05 (or IAFRI_MAX_PAYMENT_USDC env var)
   */
  maxPaymentUsdc?: number;
}

/**
 * Input schema for the iafri_tx_guard action.
 */
export const TxGuardSchema = z
  .object({
    to: z
      .string()
      .describe("Recipient EVM address (0x...) to evaluate before sending a transaction"),
    from: z.string().nullable().describe("Optional sender EVM address (0x...)"),
    token: z.string().nullable().describe("Optional token symbol (e.g. USDC) or contract address"),
    amount_usd: z
      .number()
      .positive()
      .nullable()
      .describe("Optional USD value of the planned transfer"),
    chain: z
      .enum(["base", "ethereum", "arbitrum", "optimism", "polygon"])
      .nullable()
      .describe("EVM chain to check (default: base)"),
  })
  .describe("Parameters for pre-transaction security risk screening via iAfri Tx Guard");

/**
 * Input schema for the iafri_ofac_screen action.
 */
export const OfacScreenSchema = z
  .object({
    address: z
      .string()
      .nullable()
      .describe(
        "Crypto wallet address (EVM 0x..., BTC, TRX, SOL, etc.) to screen against US Treasury OFAC SDN digital currency addresses",
      ),
    name: z
      .string()
      .nullable()
      .describe(
        "Entity or individual name to screen (exact & fuzzy) against OFAC SDN primary names and aliases",
      ),
  })
  .describe(
    "Parameters for live US Treasury OFAC SDN sanctions screening (provide address, name, or both)",
  );

/**
 * Input schema for the iafri_base_swap_quote action.
 */
export const BaseSwapQuoteSchema = z
  .object({
    token_in: z
      .string()
      .nullable()
      .describe(
        "Input token alias (WETH, USDC, ETH, CBBTC, AERO, VIRTUAL, DEGEN) or Base 0x ERC-20 address (default: WETH)",
      ),
    token_out: z
      .string()
      .nullable()
      .describe(
        "Output token alias (WETH, USDC, ETH, CBBTC, AERO, VIRTUAL, DEGEN) or Base 0x ERC-20 address (default: USDC)",
      ),
    amount_in: z
      .string()
      .nullable()
      .describe("Input amount in atomic units / wei (default: 100000000000000000 = 0.1 WETH)"),
  })
  .describe("Parameters for fetching a live Base mainnet DEX swap quote via iAfri");

/**
 * Input schema for the iafri_perp_funding_arb action.
 */
export const PerpFundingArbSchema = z
  .object({
    coin: z
      .string()
      .nullable()
      .describe(
        "Optional perpetual coin ticker filter (e.g. BTC, ETH, SOL). Omit to scan all markets.",
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .nullable()
      .describe("Maximum number of arbitrage opportunities to return (1-50, default: 15)"),
    min_apr_spread: z
      .number()
      .nullable()
      .describe("Minimum net annualized funding rate spread percentage (default: 5.0)"),
  })
  .describe(
    "Parameters for scanning cross-venue perpetual futures funding rate arbitrage opportunities",
  );
