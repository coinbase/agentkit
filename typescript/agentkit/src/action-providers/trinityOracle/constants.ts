/**
 * Trinity Cosmic Oracle service contract. The same address is deployed on Base and Arbitrum One.
 */
export const TRINITY_ORACLE_ADDRESS = "0xf6D7335C95239DD697518e575cb0caFD5560099c" as const;

/**
 * Fixed public source terms hash. The live operator only fulfills requests that use this hash;
 * the per-order nonce is the salt.
 */
export const TRINITY_SOURCE_TERMS_HASH =
  "0x3d823e84110f9acee2dc0c0108d24732c8817cff92d838b32ac7e61bcd02f083" as const;

/**
 * Recommended delivery deadline: payment time + 17 minutes. After this the full fee is refundable.
 */
export const TRINITY_DEADLINE_SECONDS = 1020n;

/**
 * Extra ETH sent above the quoted fee to absorb price movement, in basis points.
 * Any overpayment becomes withdrawable credit on the service contract.
 */
export const TRINITY_ETH_BUFFER_BPS = 200n;

export const SUPPORTED_NETWORKS = ["base-mainnet", "arbitrum-mainnet"];

export const REQUEST_STATES = [
  "Unknown",
  "Escrowed",
  "Delivered",
  "Refunded",
  "RevenuePaid",
  "RefundWithdrawn",
] as const;

export const TRINITY_ORACLE_ABI = [
  {
    type: "function",
    name: "quoteEthFee",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "usdFeeMicros",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "acceptingRequests",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "request",
    stateMutability: "payable",
    inputs: [
      { name: "nonce", type: "bytes32" },
      { name: "requestHash", type: "bytes32" },
      { name: "deadline", type: "uint64" },
    ],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    type: "function",
    name: "claimRefund",
    stateMutability: "nonpayable",
    inputs: [{ name: "requestId", type: "bytes32" }],
    outputs: [],
  },
  {
    type: "function",
    name: "requests",
    stateMutability: "view",
    inputs: [{ name: "requestId", type: "bytes32" }],
    outputs: [
      { name: "payer", type: "address" },
      { name: "requestHash", type: "bytes32" },
      { name: "paymentId", type: "bytes32" },
      { name: "resultHash", type: "bytes32" },
      { name: "amount", type: "uint128" },
      { name: "observedAt", type: "uint64" },
      { name: "paidAt", type: "uint64" },
      { name: "deliveryDeadline", type: "uint64" },
      { name: "challengeUntil", type: "uint64" },
      { name: "asset", type: "uint8" },
      { name: "state", type: "uint8" },
    ],
  },
  {
    type: "event",
    name: "Requested",
    anonymous: false,
    inputs: [
      { name: "requestId", type: "bytes32", indexed: true },
      { name: "payer", type: "address", indexed: true },
      { name: "paymentId", type: "bytes32", indexed: true },
      { name: "requestHash", type: "bytes32", indexed: false },
      { name: "paidAt", type: "uint64", indexed: false },
      { name: "deliveryDeadline", type: "uint64", indexed: false },
      { name: "asset", type: "uint8", indexed: false },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
] as const;
