import { z } from "zod";

const EVM_ADDRESS = /^0x[a-fA-F0-9]{40}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TICKER = /^[A-Za-z0-9.-]{1,20}$/;
const SWAP_TOKEN = /^(?:[A-Za-z]{2,10}|0x[a-fA-F0-9]{40})$/;
const DECIMAL_AMOUNT = /^(?:0|[1-9]\d{0,29})(?:\.\d{1,18})?$/;

const symbol = z
  .string()
  .regex(TICKER, "Expected a ticker such as ETHUSD or NVDA")
  .describe("Crypto pair or US stock ticker, e.g. ETHUSD, BTCUSD, NVDA, TSLA");

export const TradingDecisionSchema = z
  .object({
    symbol,
    side: z.enum(["buy", "sell"]).nullable().describe("The side you intend to trade, if any"),
  })
  .strip()
  .describe("Get a live trading decision for a crypto pair or US stock");

export const TokenRiskSchema = z
  .object({
    address: z
      .string()
      .describe(
        "Token contract address (0x followed by 40 hex characters) or Solana mint (base58)",
      ),
    chain: z
      .enum(["base", "ethereum", "arbitrum", "optimism", "polygon", "solana"])
      .describe("Chain the token lives on, e.g. base"),
  })
  .strip()
  .superRefine((args, ctx) => {
    const valid =
      args.chain === "solana" ? SOLANA_ADDRESS.test(args.address) : EVM_ADDRESS.test(args.address);
    if (!valid) {
      ctx.addIssue({
        code: "custom",
        path: ["address"],
        message:
          args.chain === "solana"
            ? "Expected a base58 Solana mint address"
            : "Expected an EVM address (0x followed by 40 hex characters)",
      });
    }
  })
  .describe("Check a token for honeypot, owner powers, liquidity and impersonation risks");

export const NewTokensSchema = z
  .object({
    chain: z.enum(["base", "ethereum"]).describe("Chain to scan, e.g. base"),
    minutes: z.number().int().min(5).max(1440).nullable().describe("Look-back window (default 60)"),
    verdict: z
      .enum(["LOW_RISK", "CAUTION", "HIGH_RISK"])
      .nullable()
      .describe("Keep only tokens with this verdict"),
    minLiquidityUsd: z
      .number()
      .min(0)
      .max(1e12)
      .nullable()
      .describe("Minimum pool liquidity in USD (default 10000)"),
  })
  .strip()
  .describe("List tokens launched recently, already risk-checked");

export const SwapQuoteSchema = z
  .object({
    chain: z
      .enum(["base", "ethereum", "arbitrum", "optimism", "polygon"])
      .describe("Chain, e.g. base"),
    sell: z
      .string()
      .regex(SWAP_TOKEN, "Expected ETH, WETH, USDC or a token address")
      .describe("ETH, WETH, USDC or a token address"),
    buy: z
      .string()
      .regex(SWAP_TOKEN, "Expected ETH, WETH, USDC or a token address")
      .describe("ETH, WETH, USDC or a token address"),
    amount: z
      .string()
      .regex(DECIMAL_AMOUNT, "Expected a positive decimal number such as 100 or 0.5")
      .describe("Amount of the sell token in whole units, e.g. 100 or 0.5"),
  })
  .strip()
  .describe("Simulate a swap on the best on-chain route");

export const ExplainMoveSchema = z
  .object({ symbol })
  .strip()
  .describe("Explain why a symbol is moving");

export const MarketRegimeSchema = z
  .object({
    window: z.enum(["1m", "5m", "15m"]).nullable().describe("Aggregation window (default 5m)"),
  })
  .strip()
  .describe("Get the current crypto market regime");

export const MacroCalendarSchema = z
  .object({
    days: z.number().int().min(1).max(60).nullable().describe("Days ahead (default 14)"),
    importance: z
      .enum(["high", "medium", "all"])
      .nullable()
      .describe("Minimum importance (default high)"),
  })
  .strip()
  .describe("List upcoming macro events");

export const FuturesPositioningSchema = z
  .object({
    market: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,32}$/, "Expected a market name such as gold or sp500")
      .nullable()
      .describe(
        "gold, wti, sp500, ust10y, eur, bitcoin (aliases GOLD, SPY, BTC work); null for all markets",
      ),
  })
  .strip()
  .describe("Get CFTC Commitments of Traders positioning");

export const StockFundamentalsSchema = z
  .object({
    symbols: z
      .array(z.string().regex(TICKER, "Expected a US ticker such as AAPL"))
      .min(1)
      .max(10)
      .describe('US tickers, e.g. ["AAPL", "MSFT"]'),
  })
  .strip()
  .describe("Get fundamentals of US-listed companies from SEC filings");

export const InsiderTradesSchema = z
  .object({
    symbol: z
      .string()
      .regex(TICKER, "Expected a US ticker such as TSLA")
      .describe("US ticker, e.g. TSLA"),
    days: z.number().int().min(1).max(365).nullable().describe("Look-back in days (default 90)"),
  })
  .strip()
  .describe("Get insider buying and selling from SEC Form 4 filings");

export const DecisionTrackRecordSchema = z
  .object({
    days: z.number().int().min(1).max(30).nullable().describe("Look-back in days (default 30)"),
  })
  .strip()
  .describe("Get the measured hit rates of the trading decisions");
