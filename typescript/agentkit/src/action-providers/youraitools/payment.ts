import { PaymentRequirements } from "@x402/fetch";
import { PINNED_PAYMENT_NETWORKS, PinnedPaymentNetwork, ToolSpec } from "./constants";

/**
 * One accepted payment option from an x402 402 response.
 */
export interface X402Accept {
  scheme?: string;
  network?: string;
  amount?: string;
  maxAmountRequired?: string;
  payTo?: string;
  asset?: string;
  resource?: string;
}

/**
 * Compare two chain identifiers, ignoring case for EVM hex and preserving Solana base58.
 *
 * @param left - First identifier
 * @param right - Second identifier
 * @param family - Address family that decides case sensitivity
 * @returns True when the identifiers refer to the same account or asset
 */
function sameChainId(left: string, right: string, family: "evm" | "svm"): boolean {
  return family === "evm" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/**
 * Find the pinned network entry for a v1 or CAIP-2 network name.
 *
 * @param network - Network identifier from a 402 accept
 * @returns The matching pinned network, or undefined
 */
function pinnedNetwork(network: string | undefined): PinnedPaymentNetwork | undefined {
  if (!network) {
    return undefined;
  }
  const normalized = network.toLowerCase();
  return PINNED_PAYMENT_NETWORKS.find(entry =>
    entry.networks.some(name => name.toLowerCase() === normalized),
  );
}

/**
 * Read the atomic amount from a v1 or v2 payment option.
 *
 * @param accept - Payment option from a 402 response or x402 client
 * @param accept.amount - v2 atomic amount
 * @param accept.maxAmountRequired - v1 atomic amount
 * @returns The atomic amount string, or undefined
 */
export function paymentAmount(accept: {
  amount?: string;
  maxAmountRequired?: string;
}): string | undefined {
  return accept.amount ?? accept.maxAmountRequired;
}

/**
 * Return whether a 402 payment option matches the pinned YourAITools terms for a tool.
 *
 * The option must use scheme `exact` (when present), a pinned network, that network's USDC
 * asset, the published recipient, and the tool's exact atomic amount.
 *
 * @param spec - Tool whose list price is pinned
 * @param accept - Payment option to check
 * @returns True when the option is safe to pay
 */
export function paymentOptionMatches(spec: ToolSpec, accept: X402Accept): boolean {
  if (accept.scheme && accept.scheme !== "exact") {
    return false;
  }
  const pinned = pinnedNetwork(accept.network);
  if (!pinned || !accept.asset || !accept.payTo) {
    return false;
  }
  if (paymentAmount(accept) !== spec.amountAtomic) {
    return false;
  }
  return (
    sameChainId(accept.asset, pinned.asset, pinned.family) &&
    sameChainId(accept.payTo, pinned.payTo, pinned.family)
  );
}

/**
 * Return whether a 402 document contains at least one payable option and no option that
 * would be unsafe if the x402 client selected it without the payment policy.
 *
 * Extra options are allowed only when they also match the pinned terms. A single mismatched
 * amount, network, asset, or recipient causes the whole 402 to be refused.
 *
 * @param spec - Tool whose list price is pinned
 * @param accepts - Payment options from the 402 response
 * @returns True when every listed option matches the pinned terms
 */
export function paymentTermsMatch(spec: ToolSpec, accepts: X402Accept[]): boolean {
  return accepts.length > 0 && accepts.every(accept => paymentOptionMatches(spec, accept));
}

/**
 * Build an x402 payment policy that keeps only requirements matching the pinned terms.
 *
 * @param spec - Tool whose exact atomic amount is pinned
 * @returns Policy function for {@link x402Client.registerPolicy}
 */
export function pinnedPaymentPolicy(spec: ToolSpec) {
  return (_version: number, requirements: PaymentRequirements[]): PaymentRequirements[] =>
    requirements.filter(requirement =>
      paymentOptionMatches(spec, {
        scheme: requirement.scheme,
        network: requirement.network,
        amount: requirement.amount,
        payTo: requirement.payTo,
        asset: requirement.asset,
      }),
    );
}
