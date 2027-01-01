import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { EvmWalletProvider } from "../../wallet-providers";
import { Network } from "../../network";
import {
  GetLeadLagDivergenceSchema,
  SimulateFlashflowArbitrageSchema,
  GetB20InstitutionalCarrySchema,
} from "./schemas";
import {
  DEFAULT_GATEWAY_URL,
  DEMO_SESSION_TIMEOUT_MS,
  REQUEST_TIMEOUT_MS,
  SUPPORTED_NETWORKS,
  USER_AGENT,
} from "./constants";
import {
  fetchGateway,
  readBoundedJson,
  sanitizeErrorMessage,
  sanitizeLeadLagResponse,
  sanitizePaymentChallenge,
  sanitizeSessionToken,
  sanitizeSimulationResponse,
  sanitizeVenuesResponse,
  validateGatewayUrl,
} from "./utils";

/**
 * Configuration options for TriqeeActionProvider.
 */
export interface TriqeeActionProviderConfig {
  /**
   * Custom HTTPS base URL for the Triqee gateway (defaults to `https://api.triqee.com`).
   */
  gatewayUrl?: string;

  /**
   * Optional session token for authenticated Triqee gateway requests.
   */
  sessionToken?: string;
}

/**
 * TriqeeActionProvider provides actions for autonomous agents to query
 * Tokyo CEX vs Base DEX lead-lag alpha, simulate FlashFlow arbitrage routes,
 * and query live institutional B20 RWA carry venues on Base.
 */
export class TriqeeActionProvider extends ActionProvider<EvmWalletProvider> {
  private readonly gatewayUrl: string;
  private readonly sessionToken?: string;

  /**
   * Constructs a new TriqeeActionProvider.
   *
   * @param config - Configuration options including custom HTTPS gateway URL and session token.
   */
  constructor(config?: TriqeeActionProviderConfig) {
    super("triqee", []);
    const rawGatewayUrl =
      config?.gatewayUrl || process.env.TRIQEE_GATEWAY_URL || DEFAULT_GATEWAY_URL;
    this.gatewayUrl = validateGatewayUrl(rawGatewayUrl);

    const rawSessionToken = config?.sessionToken || process.env.TRIQEE_SESSION_TOKEN;
    if (rawSessionToken) {
      const sanitizedToken = sanitizeSessionToken(rawSessionToken);
      if (!sanitizedToken) {
        throw new Error("Invalid Triqee session token.");
      }
      this.sessionToken = sanitizedToken;
    }
  }

  /**
   * Fetches real-time Tokyo CEX vs Base DEX lead-lag dislocation metrics.
   * Supports RFC-402 micropayments on Base.
   *
   * @param args - Arguments including optional pair filter and demo preview flag.
   * @returns Formatted JSON string of sanitized divergence alpha or payment challenge.
   */
  @CreateAction({
    name: "get_leadlag_divergence",
    description: `Fetch real-time lead-lag dislocation alpha between Tokyo CEX orderbooks (Binance/Bybit TY3) and Base L2 DEX pools (Uniswap V3, Aerodrome, PancakeSwap).
Returns spread in basis points (bps), signal direction, and capture confidence.
Supports RFC-402 micropayments ($0.001 USDC). Use demo=true for a preview session pass.`,
    schema: GetLeadLagDivergenceSchema,
  })
  async getLeadLagDivergence(args: z.infer<typeof GetLeadLagDivergenceSchema>): Promise<string> {
    const query = args.pair ? `?pair=${encodeURIComponent(args.pair)}` : "";
    const url = `${this.gatewayUrl}/api/v1/alpha/tokyo-divergence${query}`;
    const headers: Record<string, string> = {
      "User-Agent": USER_AGENT,
      Accept: "application/json",
    };

    if (args.demo) {
      try {
        const demoRes = await fetchGateway(
          `${this.gatewayUrl}/api/v1/alpha/verify-session?demo=true`,
          headers,
          DEMO_SESSION_TIMEOUT_MS,
        );
        if (demoRes.ok) {
          const demoData = (await readBoundedJson(demoRes)) as Record<string, unknown>;
          const demoToken = sanitizeSessionToken(demoData?.session_token);
          if (demoToken) {
            headers["X-Session-Token"] = demoToken;
          }
        } else {
          await demoRes.body?.cancel();
        }
      } catch {
        // Fall through to standard query when preview session retrieval fails
      }
    } else if (this.sessionToken) {
      headers["X-Session-Token"] = this.sessionToken;
    }

    try {
      const res = await fetchGateway(url, headers, REQUEST_TIMEOUT_MS);

      if (res.status === 200) {
        const rawData = await readBoundedJson(res);
        const sanitized = sanitizeLeadLagResponse(rawData);
        return JSON.stringify(sanitized, null, 2);
      }

      if (res.status === 402) {
        const rawChallenge = await readBoundedJson(res);
        const challenge = sanitizePaymentChallenge(rawChallenge);
        return JSON.stringify(
          {
            status: "PAYMENT_REQUIRED",
            protocol: "RFC-402",
            network: "Base Mainnet (Chain ID 8453)",
            message: "Triqee Tokyo Alpha requires a 0.001 USDC on-chain micropayment.",
            payment_details: challenge,
            instructions:
              "Transfer $0.001 USDC to recipient address on Base and pass tx_hash in X-402-Tx-Hash header.",
          },
          null,
          2,
        );
      }

      await res.body?.cancel();
      return JSON.stringify({ error: `Gateway returned HTTP status ${res.status}.` }, null, 2);
    } catch (error: unknown) {
      return JSON.stringify(
        { error: `Failed to query Triqee gateway: ${sanitizeErrorMessage(error)}` },
        null,
        2,
      );
    }
  }

  /**
   * Simulates atomic FlashFlow arbitrage routing on Base with off-chain revert protection.
   *
   * @param args - Corridor and notional trade size.
   * @returns Formatted JSON string of sanitized simulation results and profitability metrics.
   */
  @CreateAction({
    name: "simulate_flashflow_arbitrage",
    description: `Simulate zero-capital FlashFlow arbitrage routing on Base Mainnet across Uniswap V3, Aerodrome Slipstream, Curve, and PancakeSwap.
Validates off-chain profitability and revert safety.
Inputs:
- pair: Trading pair corridor ('cbbtc_usdc', 'weth_usdc', 'soeth_weth', 'cbeth_weth', 'triangular', 'b20_tbill', 'b20_gs_repo')
- notionalUsd: Trade notional size in USD (default: 1000.0)`,
    schema: SimulateFlashflowArbitrageSchema,
  })
  async simulateFlashflowArbitrage(
    args: z.infer<typeof SimulateFlashflowArbitrageSchema>,
  ): Promise<string> {
    const corridor = args.pair.toLowerCase().replace(/[/\s-]+/g, "_");
    const notional = args.notionalUsd ?? 1000.0;
    const url = `${this.gatewayUrl}/api/v1/router/quote?corridor=${encodeURIComponent(corridor)}&tranche=${encodeURIComponent(String(notional))}`;

    try {
      const res = await fetchGateway(
        url,
        {
          "User-Agent": USER_AGENT,
          Accept: "application/json",
        },
        REQUEST_TIMEOUT_MS,
      );

      if (res.ok) {
        const rawData = await readBoundedJson(res);
        const sanitized = sanitizeSimulationResponse(rawData);
        return JSON.stringify(sanitized, null, 2);
      }

      await res.body?.cancel();
      return JSON.stringify(
        { error: `Simulation failed with HTTP status ${res.status}.` },
        null,
        2,
      );
    } catch (error: unknown) {
      return JSON.stringify({ error: `Simulation error: ${sanitizeErrorMessage(error)}` }, null, 2);
    }
  }

  /**
   * Queries live institutional B20 RWA carry venues and yields from the Triqee gateway on Base.
   *
   * @param args - Filter for asset class (TREASURY, REPO, EQUITY, ALL).
   * @returns Formatted JSON string of sanitized live B20 institutional carry opportunities.
   */
  @CreateAction({
    name: "get_b20_institutional_carry",
    description: `Query live carry yields and venue metadata for institutional Real World Assets (RWAs) on Base B20 from the Triqee gateway.
Filters by assetClass: TREASURY, REPO, EQUITY, or ALL.`,
    schema: GetB20InstitutionalCarrySchema,
  })
  async getB20InstitutionalCarry(
    args: z.infer<typeof GetB20InstitutionalCarrySchema>,
  ): Promise<string> {
    const filter = args.assetClass || "ALL";
    const query = filter !== "ALL" ? `?asset_class=${encodeURIComponent(filter)}` : "";
    const url = `${this.gatewayUrl}/api/v1/router/venues${query}`;

    try {
      const res = await fetchGateway(
        url,
        {
          "User-Agent": USER_AGENT,
          Accept: "application/json",
        },
        REQUEST_TIMEOUT_MS,
      );

      if (!res.ok) {
        await res.body?.cancel();
        return JSON.stringify(
          { error: `Failed to fetch B20 carry venues: HTTP status ${res.status}.` },
          null,
          2,
        );
      }

      const rawData = await readBoundedJson(res);
      const sanitized = sanitizeVenuesResponse(rawData, filter);
      return JSON.stringify(sanitized, null, 2);
    } catch (error: unknown) {
      return JSON.stringify(
        { error: `Failed to fetch B20 carry data: ${sanitizeErrorMessage(error)}` },
        null,
        2,
      );
    }
  }

  /**
   * Checks if the Triqee action provider supports the given network.
   *
   * @param network - The network to check.
   * @returns True if network is Base Mainnet or Base Sepolia, false otherwise.
   */
  supportsNetwork(network: Network): boolean {
    return (
      network.protocolFamily === "evm" &&
      Boolean(
        network.networkId &&
          SUPPORTED_NETWORKS.includes(network.networkId as (typeof SUPPORTED_NETWORKS)[number]),
      )
    );
  }
}

/**
 * Factory function to create a new TriqeeActionProvider instance.
 *
 * @param config - Optional configuration object.
 * @returns A new TriqeeActionProvider.
 */
export const triqeeActionProvider = (config?: TriqeeActionProviderConfig) =>
  new TriqeeActionProvider(config);
