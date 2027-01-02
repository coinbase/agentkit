/**
 * Default base URL of the Agentic Finance Graph public API.
 */
export const AGENTIC_FINANCE_GRAPH_API_URL = "https://agenticfinancegraph.com";

/**
 * Default timeout for a single API request, in milliseconds.
 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

/**
 * The chain whose agents and payments the ledger measures in full (CAIP-2).
 */
export const BASE_MAINNET = "eip155:8453";

/**
 * Decimals of the USDC base units used in agent statements.
 */
export const USDC_DECIMALS = 6;

/**
 * Maximum number of recent detections returned with an agent check.
 */
export const MAX_AGENT_DETECTIONS = 5;

/**
 * Maximum number of entries passed through from a list in an API answer.
 */
export const MAX_LIST_ENTRIES = 20;

/**
 * Maximum number of Merkle proof nodes passed through: one for each level of the tree.
 */
export const MAX_PROOF_NODES = 64;

/**
 * The shapes a text from the API may have. The answers sit right before a payment decision and
 * come from an outside service, so the model never gets free text from it: a value that does not
 * have the shape of what it should be becomes null.
 */
export const TEXT_SHAPES = {
  /** A token id, slug, chain, kind, severity, unit, definition id or key id. */
  identifier: /^[a-z0-9][a-z0-9_.:-]{0,39}$/i,
  /** An ISO 8601 date, with or without a time in UTC. */
  time: /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z)?$/,
  hostname: /^(?=.{1,253}$)[a-z0-9_-]+(\.[a-z0-9_-]+)+$/i,
  /** A count written as a decimal string. */
  count: /^\d{1,20}$/,
  hash: /^0x[0-9a-f]{64}$/i,
  /** An Ed25519 signature in base64. */
  signature: /^[a-z0-9+/]{86}==$/i,
} as const;

/**
 * How a wallet came to be bound to a registration, by the ledger's method number.
 */
export const BINDING_METHODS: Readonly<Record<number, string>> = {
  1: "holds the registration (ERC-721 ownerOf)",
  3: "is the agent's payment wallet in the ERC-8004 registry (agentWallet)",
  6: "is the account the registration was minted to, and went on paying after it moved",
};

/**
 * What the public x402 directory can say about a payTo and a site (definition seller.host.v1).
 */
export const SITE_MATCHES = [
  "listed_for_this_site",
  "listed_for_same_domain",
  "listed_for_another_site",
  "site_listed_with_other_addresses",
  "domain_listed_with_other_addresses",
  "not_known",
] as const;

/**
 * Meaning of each public liveness level. The public rank starts at L7: a level is earned by
 * observed payments, never by registration or self-declaration.
 */
export const LIVENESS_LEVELS: Readonly<Record<number, string>> = {
  7: "A wallet bound to this registration made a payment that left the agent's control, after the agent was registered.",
  8: "L7, and a bound wallet holds at least $10 in stablecoins.",
  9: "L8, and its payments reached at least three independent counterparties in the last 30 days.",
};

/**
 * Headline figures returned by get_agent_economy_overview, in display order.
 */
export const OVERVIEW_FIGURES = [
  "registrations_minted_total",
  "actors_l7_plus",
  "actors_l8_plus",
  "actors_l9",
  "observed_pay_usd_total",
  "observed_pay_usd_own_positions",
  "observed_pay_usd_left_control",
  "pass_through_pay_usd_excluded",
  "pay_usd_last_day",
  "pay_usd_7d_avg",
  "observed_pay_usd_median",
  "detections_7d",
  "live_incidents",
  "poison_wallets_targeted_7d",
] as const;

/**
 * What speaks against paying an address, one sentence for each fact.
 */
export const ADDRESS_WARNINGS = {
  planted:
    "This address was planted as a look-alike in an agent wallet's payment history, or runs the code such copies run. Confirm the address another way before paying.",
  takenOver:
    "A payment to this address does not stay there: a program on the wallet hands it on at once to an address that collects from other people's wallets.",
  deadEnd:
    "Nobody holds a key for this address, for example because it is a burn address: money sent to it cannot be moved again.",
} as const;
