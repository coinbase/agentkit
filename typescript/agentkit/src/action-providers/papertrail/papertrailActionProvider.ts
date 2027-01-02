import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { Network } from "../../network";
import { CreateAction } from "../actionDecorator";
import { EvmWalletProvider } from "../../wallet-providers";
import { sanitizeOnchainMetadata } from "../../utils";
import {
  OracleArbSniperSchema,
  WeatherConsensusSchema,
  BreakingResolutionSchema,
  BaseGasOracleSchema,
} from "./schemas";

const GATEWAY_BASE = "https://x402.bankr.bot/0xd310be91d846249f2640aeeda580b3a3b2224e73";
const DEFAULT_TIMEOUT_MS = 10000;
const MAX_RESPONSE_CHARS = 4000;

function sanitizePayload(value: unknown): unknown {
  if (typeof value === "string") {
    return sanitizeOnchainMetadata(value, 200);
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map(sanitizePayload);
  }
  if (value !== null && typeof value === "object") {
    const cleaned: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      const sanitizedKey = sanitizeOnchainMetadata(key, 50);
      cleaned[sanitizedKey] = sanitizePayload(val);
    }
    return cleaned;
  }
  return value;
}

async function fetchFromGateway(endpoint: string): Promise<string> {
  const url = `${GATEWAY_BASE}/${endpoint}`;
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });

    if (res.status === 402) {
      return `Error: HTTP 402 Payment Required - ${endpoint} requires x402 payment in USDC on Base mainnet.`;
    }

    if (!res.ok) {
      return `Error fetching from PaperTrail API (${endpoint}): HTTP ${res.status} ${res.statusText}`;
    }

    const data = await res.json();
    const sanitized = sanitizePayload(data);
    const jsonString = JSON.stringify(sanitized, null, 2);

    if (jsonString.length > MAX_RESPONSE_CHARS) {
      return jsonString.slice(0, MAX_RESPONSE_CHARS) + "\n...[truncated: response exceeds size cap]";
    }

    return jsonString;
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return `Error fetching ${endpoint}: ${errorMsg}`;
  }
}

/**
 * PaperTrailActionProvider provides actions for prediction market arbitrage,
 * weather consensus, and Base L2 telemetry via x402 micropayments.
 */
export class PaperTrailActionProvider extends ActionProvider<EvmWalletProvider> {
  constructor() {
    super("papertrail", []);
  }

  @CreateAction({
    name: "get_oracle_arb_sniper",
    description: "Fetches live Polymarket UMA dispute window and post-settlement arbitrage opportunities via x402 ($0.005 USDC on Base).",
    schema: OracleArbSniperSchema,
  })
  async getOracleArbSniper(
    _walletProvider: EvmWalletProvider,
    _args: z.infer<typeof OracleArbSniperSchema>,
  ): Promise<string> {
    return fetchFromGateway("polymarket-oracle-arb-sniper");
  }

  @CreateAction({
    name: "get_weather_consensus",
    description: "Fetches numerical weather prediction ensemble (ECMWF, GFS) and calibrated NO-bracket edge on Polymarket ($0.005 USDC on Base).",
    schema: WeatherConsensusSchema,
  })
  async getWeatherConsensus(
    _walletProvider: EvmWalletProvider,
    _args: z.infer<typeof WeatherConsensusSchema>,
  ): Promise<string> {
    return fetchFromGateway("polymarket-weather-consensus");
  }

  @CreateAction({
    name: "get_breaking_resolution",
    description: "Queries official breaking resolution feed (AP, NOAA, BLS) for fast discount settlement harvesting ($0.002 USDC on Base).",
    schema: BreakingResolutionSchema,
  })
  async getBreakingResolution(
    _walletProvider: EvmWalletProvider,
    _args: z.infer<typeof BreakingResolutionSchema>,
  ): Promise<string> {
    return fetchFromGateway("polymarket-breaking-resolution-feed");
  }

  @CreateAction({
    name: "get_base_gas_oracle",
    description: "Fetches real-time base fee and priority fee recommendations for Base L2 in sub-10ms ($0.001 USDC on Base).",
    schema: BaseGasOracleSchema,
  })
  async getBaseGasOracle(
    _walletProvider: EvmWalletProvider,
    _args: z.infer<typeof BaseGasOracleSchema>,
  ): Promise<string> {
    return fetchFromGateway("base-gas-oracle");
  }

  supportsNetwork(network: Network): boolean {
    return network.protocolFamily === "evm" && network.networkId === "base-mainnet";
  }
}

export const papertrailActionProvider = () => new PaperTrailActionProvider();
