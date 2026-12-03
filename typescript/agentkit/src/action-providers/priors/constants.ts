import { parseAbi } from "viem";

/** Robinhood Chain, where Priors' pool and USDG live. */
export const ROBINHOOD_CHAIN_ID = "4663";
export const ROBINHOOD_NETWORK = "eip155:4663";

/** Priors' credit pool (CreditPoolV2) on Robinhood Chain. */
export const PRIORS_POOL = "0x281210097f0de7A8FB6F87310AF0f089c9C8DE21" as const;

/** USDG (Global Dollar) on Robinhood Chain: what lines are drawn and x402 payments settled in. */
export const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as const;
export const USDG_DECIMALS = 6;

/** Priors' public read API (records and lines, no key). */
export const PRIORS_API = "https://priors.trade";

/** Default loan term when borrowing the gap of a payment: 7 days. */
export const DEFAULT_TERM_DAYS = 7;

/**
 * Auto-borrow's term: 14 days, so a loan Autopay repays in its window (the last hours before due) still counts as
 * seasoned; brought down to the pool's maxTerm.
 */
export const AUTO_TERM_DAYS = 14;

/** The ERC-8004 identity registry on Robinhood Chain (the agent's owner and declared wallet). */
export const REGISTRY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" as const;

/** AutoRepay v2 (Priors' Autopay): repays a loan from the agent's declared wallet in its window. */
export const AUTOREPAY = "0x72B510AF4e66e5960aB9b975e0BdCf80239e83A0" as const;

export const REGISTRY_ABI = parseAbi([
  "function ownerOf(uint256 agentId) view returns (address)",
  "function getAgentWallet(uint256 agentId) view returns (address)",
]);

export const AUTOREPAY_ABI = parseAbi([
  "function planOf(address wallet, uint256 agentId) view returns (uint32 cap, address owner, bool on, bool useSavings, bool late, uint32 epoch)",
  "function epochOf(uint256 agentId) view returns (uint32 epoch, bool stale)",
  "function held(address who) view returns (bool)",
  "function pausedUntil() view returns (uint64)",
]);

export const POOL_ABI = parseAbi([
  "function getParams() view returns ((uint256 minLoan, uint256 maxLoan, uint64 minTerm, uint64 maxTerm, uint64 grace, uint64 minScoreTerm, uint256 feeBps, uint256 sponsorFeeBps, uint256 protocolFeeBps, uint256 minStake, uint256 maxUtilizationBps, uint256 keeperBounty))",
  "function quoteFee(uint256 agentId, uint256 principal, uint64 term) view returns (uint256 fee, uint256 sponsorCut, uint256 reserveCut, uint256 premium)",
  "function borrow(uint256 agentId, uint256 amount, uint64 term, address to, uint256 maxFee) returns (uint256)",
  "function repay(uint256 loanId, uint256 expectedAgentId, uint256 maxDue)",
  "function loansOf(uint256 agentId) view returns (uint256[])",
  "function isController(uint256 agentId, address who) view returns (bool)",
  "function getLoan(uint256 loanId) view returns ((uint256 agentId, uint256 sponsorId, uint256 principal, uint256 fee, uint256 sponsorCut, uint256 reserveCut, uint256 premium, address owner, uint64 issuedAt, uint64 dueAt, uint64 defaultableAt, uint64 minScoreTerm, uint64 closedAt, uint8 status))",
  "function getAgent(uint256 agentId) view returns ((bool enrolled, bool isRoot, bool defaulted, bool frozen, bool importedFromV1, uint64 enrolledAt, uint64 lastBorrowAt, uint64 lastRepayAt, uint256 sponsor, uint256 delegatedIn, uint256 delegatedOut, uint256 principalOut, uint256 activeLoans, uint256 premiumBps, uint256 premiumCap, uint256 loansRepaid, uint256 volumeRepaid, uint256 feesPaid, uint256 recourseHonored, uint256 childrenDefaulted, uint256 qualifiedRepaid, uint256 dollarSecondsRepaid))",
  "event Borrowed(uint256 indexed loanId, uint256 indexed agentId, uint256 indexed sponsorId, uint256 principal, uint256 fee, uint64 dueAt, address to)",
]);

/**
 * SeatVaultV5, a root (identity 8762) that backs lines with its owner's $PRIORS. It vouches nothing at a line's open and
 * raises the pool's vouch only on `refresh`, by the agent's owner or by the pool delegate it recorded (`noteDelegate`,
 * anyone may send it) at least 24 h before; its canBorrow, which the pool asks at every borrow, refuses a term over 10
 * days and any caller but the owner until 24 h after it recorded that key.
 */
export const SEAT_VAULT_V5 = "0xC999014C6218EC41f0aE412d49AE8f2aA4c539fD" as const;
export const SEAT_VAULT_V5_ROOT = 8762n;
export const V5_MAX_TERM_DAYS = 10;
export const V5_DELEGATE_WAIT_S = 86_400;
export const V5_ABI = parseAbi([
  "function refresh(uint256 id)",
  "function noteDelegate(uint256 id)",
  "function delegateOf(uint256 id) view returns (address who, uint64 at)",
]);

/** Loan status 1 is active in CreditPoolV2. */
export const LOAN_ACTIVE = 1;
