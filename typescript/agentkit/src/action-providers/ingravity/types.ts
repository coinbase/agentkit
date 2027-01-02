export interface IngravityActionProviderConfig {
  /**
   * Gateway URL for the Ingravity Cloudflare Edge Worker.
   * Defaults to https://red-shape-1b3b.daviddelmoral79.workers.dev.
   */
  workerUrl?: string;

  /**
   * Maximum USDC expenditure allowed per action call (must be a non-negative finite number, e.g., 0.10).
   * Defaults to 0.15 USDC (covering fast-ping, tx-firewall, token-rug-scanner, and defi-math-guard)
   * and must be explicitly raised for higher-tier audits. Enforced fail-closed before signing and via x402 spend controls.
   */
  maxSpendUsdc?: number;

  /**
   * Optional capital at risk in USD under agent management for firewall SLA quoting.
   */
  capitalAtRiskUsd?: number;

  /**
   * Whether to cache X-Ingravity-Receipt-Token headers within the session to avoid duplicate spend.
   * Defaults to true.
   */
  enableReceiptCache?: boolean;

  /**
   * Optional prepaid X-Ingravity-Pass token for zero-facilitator instant settlement.
   */
  passToken?: string;
}

export interface X402AcceptOption {
  scheme?: string;
  network?: string;
  asset?: string;
  payTo?: string;
  amount?: string;
  maxAmountRequired?: string;
  extra?: Record<string, unknown>;
}

export interface X402ChallengePayload {
  x402Version?: number;
  error?: string;
  accepts?: X402AcceptOption[];
}

export interface IngravityExecutionOptions {
  tier?: "FULL" | "ESSENTIAL";
  cacheTarget?: string;
}
