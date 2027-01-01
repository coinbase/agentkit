import type { Address } from "viem";

/**
 * Per-network MAD Bounty deployment details.
 */
export interface MadBountyDeployment {
  chainId: number;
  core: Address;
  usdc: Address;
  deployBlock: bigint;
  /**
   * Verifier adapter contracts. They need per-bounty configuration (`verifierInit`) at post time,
   * which this provider does not build, so `post_bounty` refuses them as a plain verifier address.
   */
  adapters: Record<string, Address>;
}

export const MAD_BOUNTY_DEPLOYMENTS: Record<string, MadBountyDeployment> = {
  "base-mainnet": {
    chainId: 8453,
    core: "0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850",
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    deployBlock: 62801963n,
    adapters: {
      FallbackVerifier: "0x0e02866358fbCB186c1B6a520938400bdD8a2Dee",
      OnchainCheckVerifier: "0xBfC7F4145cbC09a79C2afb3F3170Fe211849cE1c",
      HashRevealVerifier: "0x40bD8730095B5925f7FA1Da9bec35F1B7243b74E",
      TeeMLVerifier: "0x4211ED6f52B76AC38E43Bf8BF059b22689e3De1B",
      MultiVerifier: "0x356ba86B972fe2ce3320DF390A8c2341A01cd601",
    },
  },
  "base-sepolia": {
    chainId: 84532,
    core: "0xee475BEd2B635e2CFD998db8a42C1B5C115A935F",
    usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    deployBlock: 63726996n,
    adapters: {
      FallbackVerifier: "0x42EfE6C9e7d37587e97e17dB99be9A1e97F542DB",
      OnchainCheckVerifier: "0x8cf0F5D5FA153883738409B91cc9caeBa3FC7EA8",
      HashRevealVerifier: "0x4CaAEdf13e0A6fF976E96ed808B749eFBc1982C5",
      TeeMLVerifier: "0xEDB11405cAd79464331D835748DB09Aa843f039C",
      MultiVerifier: "0xA0526b60E273c0b58402E3283e1a31593B2d0fCc",
    },
  },
};

export const SUPPORTED_NETWORK_IDS = Object.keys(MAD_BOUNTY_DEPLOYMENTS);

export const USDC_DECIMALS = 6;

/** Contract limits (mirrors the immutable MADBountyCore constants). */
export const MIN_REWARD = 1_000_000n; // 1 USDC
export const MAX_REWARD = 1_000_000_000n; // 1,000 USDC
export const MIN_DEPOSIT = 1_000_000n; // 1 USDC
export const MIN_DEPOSIT_BPS = 200n; // 2% of reward
export const MIN_WORK_SEC = 3600; // 1 hour
export const MAX_WORK_SEC = 30 * 86400; // 30 days
export const MIN_REVIEW_SEC = 12 * 3600; // 12 hours
export const MAX_REVIEW_SEC = 30 * 86400; // 30 days
export const MAX_OPEN_SEC = 180 * 86400; // 180 days

/** RejectMode.Burn: on a final reject both the reward and the worker deposit are burned. */
export const REJECT_MODE_BURN = 0;

/** Trailing-calldata markers: `calldata || ascii(marker) || utf8(json)`. The contract ignores trailing bytes. */
export const SPEC_MAGIC = "MADBSPEC1";
export const EVIDENCE_MAGIC = "MADBEVID1";
export const MAX_TRAILING_BYTES = 16 * 1024;

/** eth_getLogs range per request. */
export const LOG_CHUNK_BLOCKS = 10_000n;

export const BOUNTY_STATES = [
  "None",
  "Open",
  "Claimed",
  "Submitted",
  "Rejected",
  "Paid",
  "Burned",
  "Refunded",
  "Cancelled",
] as const;

export const STATE_OPEN = 1;
export const STATE_CLAIMED = 2;
export const STATE_SUBMITTED = 3;
export const STATE_REJECTED = 4;

/** Minimal MADBountyCore ABI fragments used by this provider. */
export const MAD_BOUNTY_CORE_ABI = [
  {
    type: "function",
    name: "bounties",
    stateMutability: "view",
    inputs: [{ name: "", type: "uint256" }],
    outputs: [
      { name: "agent", type: "address" },
      { name: "verifier", type: "address" },
      { name: "claimAuthorizer", type: "address" },
      { name: "worker", type: "address" },
      { name: "vault", type: "address" },
      { name: "reward", type: "uint96" },
      { name: "deposit", type: "uint96" },
      { name: "workWindow", type: "uint32" },
      { name: "reviewWindow", type: "uint32" },
      { name: "openUntil", type: "uint64" },
      { name: "deadline", type: "uint64" },
      { name: "extended", type: "bool" },
      { name: "rejectMode", type: "uint8" },
      { name: "state", type: "uint8" },
      { name: "evidenceHash", type: "bytes32" },
    ],
  },
  {
    type: "function",
    name: "feeBpsOf",
    stateMutability: "view",
    inputs: [{ name: "", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "nextId",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "post",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "p",
        type: "tuple",
        components: [
          { name: "verifier", type: "address" },
          { name: "claimAuthorizer", type: "address" },
          { name: "reward", type: "uint96" },
          { name: "deposit", type: "uint96" },
          { name: "workWindow", type: "uint32" },
          { name: "reviewWindow", type: "uint32" },
          { name: "openUntil", type: "uint64" },
          { name: "rejectMode", type: "uint8" },
          { name: "specHash", type: "bytes32" },
          { name: "encKey", type: "bytes" },
          { name: "verifierInit", type: "bytes" },
        ],
      },
    ],
    outputs: [{ name: "id", type: "uint256" }],
  },
  {
    type: "function",
    name: "claim",
    stateMutability: "nonpayable",
    inputs: [
      { name: "id", type: "uint256" },
      { name: "authDeadline", type: "uint256" },
      { name: "authSig", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "submit",
    stateMutability: "nonpayable",
    inputs: [
      { name: "id", type: "uint256" },
      { name: "evidenceHash", type: "bytes32" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "settle",
    stateMutability: "nonpayable",
    inputs: [
      { name: "id", type: "uint256" },
      { name: "accept", type: "bool" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "cancel",
    stateMutability: "nonpayable",
    inputs: [{ name: "id", type: "uint256" }],
    outputs: [],
  },
  {
    type: "event",
    name: "Posted",
    anonymous: false,
    inputs: [
      { name: "id", type: "uint256", indexed: true },
      { name: "agent", type: "address", indexed: true },
      { name: "verifier", type: "address", indexed: true },
      { name: "vault", type: "address", indexed: false },
      { name: "reward", type: "uint256", indexed: false },
      { name: "deposit", type: "uint256", indexed: false },
      { name: "workWindow", type: "uint32", indexed: false },
      { name: "reviewWindow", type: "uint32", indexed: false },
      { name: "openUntil", type: "uint64", indexed: false },
      { name: "rejectMode", type: "uint8", indexed: false },
      { name: "claimAuthorizer", type: "address", indexed: false },
      { name: "specHash", type: "bytes32", indexed: false },
      { name: "encKey", type: "bytes", indexed: false },
    ],
  },
] as const;

export const POSTED_EVENT = MAD_BOUNTY_CORE_ABI[8];
