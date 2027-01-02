import { NodetrailClient } from "./client";

/**
 * The Nodetrail actions, in the order they are registered on the provider.
 * Prices are display metadata from https://nodetrail.io/llms.txt. The
 * amount actually paid is always read from the 402 quote at runtime.
 */
export const NODETRAIL_ACTIONS = [
  { id: "pre_trade", name: "nodetrail_pre_trade", label: "Pre-Trade Check", priceUsd: "0.05" },
  { id: "firewall", name: "nodetrail_firewall", label: "Firewall Check", priceUsd: "0.03" },
  { id: "trio_scan", name: "nodetrail_trio_scan", label: "Trio Scan", priceUsd: "0.05" },
  { id: "token_scan", name: "nodetrail_token_scan", label: "Token Scan", priceUsd: "0.01" },
  { id: "wallet_scan", name: "nodetrail_wallet_scan", label: "Wallet Scan", priceUsd: "0.02" },
  { id: "dev_scan", name: "nodetrail_dev_scan", label: "Dev Scan", priceUsd: "0.03" },
  { id: "drift", name: "nodetrail_drift_check", label: "Drift Check", priceUsd: "0.01" },
  { id: "fee_trail", name: "nodetrail_fee_trail", label: "Fee-Trail", priceUsd: "0.05" },
  { id: "launch_block", name: "nodetrail_launch_block", label: "Launch-Block", priceUsd: "0.02" },
  { id: "payee_check", name: "nodetrail_payee_check", label: "Payee-Check", priceUsd: "0.02" },
  { id: "info", name: "nodetrail_info", label: "Info", priceUsd: "0" },
  {
    id: "swap_preflight",
    name: "nodetrail_swap_preflight",
    label: "Swap Preflight",
    priceUsd: "0.05",
    description:
      "Preflight check plus a link to finish on nodetrail.io. Runs the pre-trade check first. Never signs, never submits a trade.",
  },
] as const;

export type NodetrailActionId = (typeof NODETRAIL_ACTIONS)[number]["id"];

/** Dispatch one action id to the Nodetrail client. */
export async function dispatch(
  client: NodetrailClient,
  id: string,
  input: Record<string, any>,
): Promise<unknown> {
  switch (id) {
    case "pre_trade":
      return client.preTrade(input as { address: string; chain: string; payee: string });
    case "firewall":
      return client.firewall(input as { address: string; chain: string });
    case "trio_scan":
      return client.trioScan(input as { address: string; wallet: string });
    case "token_scan":
      return client.tokenScan(input as { address: string });
    case "wallet_scan":
      return client.walletScan(input as { address: string });
    case "dev_scan":
      return client.devScan(input as { address: string });
    case "drift":
      return client.driftCheck(input as { address: string; chain: string; baseline_hash: string });
    case "fee_trail":
      return client.feeTrail(input);
    case "launch_block":
      return client.launchBlock(input as { coin: string });
    case "payee_check":
      return client.payeeCheck(input as { address: string });
    case "info":
      return client.info();
    case "swap_preflight":
      return client.swapPreflight(input as { address: string; chain: string; payee: string });
    default:
      throw new Error("Unknown Nodetrail action: " + id);
  }
}
