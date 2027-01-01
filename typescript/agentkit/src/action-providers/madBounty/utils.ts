import {
  type Address,
  type Hex,
  bytesToHex,
  concatHex,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  getAddress,
  hexToBytes,
  keccak256,
  parseEventLogs,
  parseUnits,
  stringToBytes,
  stringToHex,
} from "viem";
import {
  LOG_CHUNK_BLOCKS,
  MAD_BOUNTY_CORE_ABI,
  MAD_BOUNTY_DEPLOYMENTS,
  MAX_TRAILING_BYTES,
  MIN_DEPOSIT,
  MIN_DEPOSIT_BPS,
  POSTED_EVENT,
  SPEC_MAGIC,
  USDC_DECIMALS,
  type MadBountyDeployment,
} from "./constants";
import type { EvmWalletProvider } from "../../wallet-providers";

/**
 * A decoded `bounties(id)` record.
 */
export interface BountyRecord {
  id: bigint;
  agent: Address;
  verifier: Address;
  claimAuthorizer: Address;
  worker: Address;
  vault: Address;
  reward: bigint;
  deposit: bigint;
  workWindow: number;
  reviewWindow: number;
  openUntil: bigint;
  deadline: bigint;
  extended: boolean;
  rejectMode: number;
  state: number;
  evidenceHash: Hex;
}

type BountyTuple = readonly [
  Address,
  Address,
  Address,
  Address,
  Address,
  bigint,
  bigint,
  number,
  number,
  bigint,
  bigint,
  boolean,
  number,
  number,
  Hex,
];

/**
 * Returns the MAD Bounty deployment for the wallet's current network.
 *
 * @param walletProvider - The wallet provider.
 * @returns The deployment.
 */
export function getDeployment(walletProvider: EvmWalletProvider): MadBountyDeployment {
  const networkId = walletProvider.getNetwork().networkId ?? "";
  const deployment = MAD_BOUNTY_DEPLOYMENTS[networkId];
  if (!deployment) {
    throw new Error(
      `MAD Bounty is not deployed on network '${networkId}'. Supported: base-mainnet, base-sepolia.`,
    );
  }
  return deployment;
}

/**
 * Reads one bounty from the core contract.
 *
 * @param walletProvider - The wallet provider.
 * @param deployment - The deployment to read from.
 * @param id - The bounty id.
 * @returns The bounty record (state 0 means it does not exist).
 */
export async function readBounty(
  walletProvider: EvmWalletProvider,
  deployment: MadBountyDeployment,
  id: bigint,
): Promise<BountyRecord> {
  const t = (await walletProvider.readContract({
    address: deployment.core,
    abi: MAD_BOUNTY_CORE_ABI,
    functionName: "bounties",
    args: [id],
  })) as unknown as BountyTuple;
  return {
    id,
    agent: t[0],
    verifier: t[1],
    claimAuthorizer: t[2],
    worker: t[3],
    vault: t[4],
    reward: BigInt(t[5]),
    deposit: BigInt(t[6]),
    workWindow: Number(t[7]),
    reviewWindow: Number(t[8]),
    openUntil: BigInt(t[9]),
    deadline: BigInt(t[10]),
    extended: Boolean(t[11]),
    rejectMode: Number(t[12]),
    state: Number(t[13]),
    evidenceHash: t[14],
  };
}

/**
 * Formats a USDC base-unit amount for display.
 *
 * @param amount - Amount in USDC base units (6 decimals).
 * @returns Human-readable amount, e.g. "2.5 USDC".
 */
export function formatUsdc(amount: bigint): string {
  return `${formatUnits(amount, USDC_DECIMALS)} USDC`;
}

/**
 * Parses a decimal USDC string into base units.
 *
 * @param amount - Decimal amount, e.g. "2.5".
 * @returns Amount in base units.
 */
export function parseUsdc(amount: string): bigint {
  return parseUnits(amount, USDC_DECIMALS);
}

/**
 * Minimum worker deposit for a reward: max(1 USDC, 2% of reward).
 *
 * @param reward - Reward in USDC base units.
 * @returns Minimum deposit in USDC base units.
 */
export function minDepositFor(reward: bigint): bigint {
  const pct = (reward * MIN_DEPOSIT_BPS) / 10_000n;
  return pct > MIN_DEPOSIT ? pct : MIN_DEPOSIT;
}

/**
 * Formats a unix timestamp (seconds) as ISO-8601, or "none" for 0.
 *
 * @param ts - Unix seconds.
 * @returns The formatted time.
 */
export function formatTime(ts: bigint): string {
  if (ts === 0n) return "none";
  return new Date(Number(ts) * 1000).toISOString();
}

/**
 * Serialises a JSON value with object keys sorted (deterministic bytes for hashing).
 *
 * @param value - The value to serialise.
 * @returns Canonical JSON text.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(v => canonicalJson(v)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter(k => obj[k] !== undefined)
    .sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/**
 * Appends `ascii(magic) || payload` to ABI-encoded calldata. The contract ignores trailing bytes,
 * so the payload is published on-chain at no protocol cost.
 *
 * @param calldata - ABI-encoded calldata.
 * @param magic - Marker string (MADBSPEC1 or MADBEVID1).
 * @param payload - UTF-8 payload bytes.
 * @returns The extended calldata.
 */
export function appendTrailing(calldata: Hex, magic: string, payload: Uint8Array): Hex {
  if (payload.length === 0) throw new Error("Trailing payload is empty.");
  if (payload.length > MAX_TRAILING_BYTES) {
    throw new Error(`Payload is ${payload.length} bytes; max is ${MAX_TRAILING_BYTES}.`);
  }
  return concatHex([calldata, stringToHex(magic), bytesToHex(payload)]);
}

/**
 * Recovers the spec published after the MADBSPEC1 marker of a post() transaction input. Every marker
 * occurrence is tried from the end, and the bytes are only accepted if keccak256 equals specHash.
 *
 * @param input - The post() transaction input.
 * @param specHash - The specHash from the Posted event.
 * @returns The parsed spec object, or undefined if absent or unverifiable.
 */
export function extractSpec(input: Hex, specHash: Hex): Record<string, unknown> | undefined {
  const bytes = hexToBytes(input);
  const magic = stringToBytes(SPEC_MAGIC);
  for (let at = bytes.length - magic.length; at >= 0; at--) {
    let match = true;
    for (let j = 0; j < magic.length; j++) {
      if (bytes[at + j] !== magic[j]) {
        match = false;
        break;
      }
    }
    if (!match) continue;
    const candidate = bytes.slice(at + magic.length);
    if (candidate.length === 0 || keccak256(candidate).toLowerCase() !== specHash.toLowerCase()) {
      continue;
    }
    try {
      const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(candidate));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Approves `amount` USDC to the core contract if the current allowance is lower.
 *
 * @param walletProvider - The wallet provider.
 * @param deployment - The deployment.
 * @param amount - Amount in base units.
 * @returns The approval tx hash, or undefined if no approval was needed.
 */
export async function approveUsdcIfNeeded(
  walletProvider: EvmWalletProvider,
  deployment: MadBountyDeployment,
  amount: bigint,
): Promise<Hex | undefined> {
  const owner = walletProvider.getAddress() as Address;
  const allowance = (await walletProvider.readContract({
    address: deployment.usdc,
    abi: erc20Abi,
    functionName: "allowance",
    args: [owner, deployment.core],
  })) as bigint;
  if (allowance >= amount) return undefined;
  const hash = await walletProvider.sendTransaction({
    to: deployment.usdc,
    data: encodeFunctionData({
      abi: erc20Abi,
      functionName: "approve",
      args: [deployment.core, amount],
    }),
  });
  await walletProvider.waitForTransactionReceipt(hash);
  return hash;
}

/**
 * Reads the wallet's USDC balance.
 *
 * @param walletProvider - The wallet provider.
 * @param deployment - The deployment.
 * @returns Balance in base units.
 */
export async function usdcBalance(
  walletProvider: EvmWalletProvider,
  deployment: MadBountyDeployment,
): Promise<bigint> {
  return (await walletProvider.readContract({
    address: deployment.usdc,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [walletProvider.getAddress() as Address],
  })) as bigint;
}

/**
 * Extracts the bounty id from the Posted event in a post() receipt.
 *
 * @param receipt - The transaction receipt.
 * @param core - The core contract address.
 * @returns The bounty id, or undefined if no Posted event was found.
 */
export function postedIdFromReceipt(
  receipt: { logs?: readonly unknown[] } | undefined,
  core: Address,
): bigint | undefined {
  if (!receipt?.logs) return undefined;
  const logs = parseEventLogs({
    abi: [POSTED_EVENT],
    eventName: "Posted",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    logs: receipt.logs as any,
  });
  const ours = logs.find(l => l.address && getAddress(l.address) === getAddress(core));
  return ours ? (ours.args as { id: bigint }).id : undefined;
}

/**
 * True if `a` and `b` are the same address (case-insensitive).
 *
 * @param a - First address.
 * @param b - Second address.
 * @returns Whether they match.
 */
export function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Best-effort lookup of on-chain spec titles for a set of bounty ids. Scans Posted logs backwards
 * from the latest block in chunks of LOG_CHUNK_BLOCKS until every id is found or the deploy block
 * is reached, then reads each post() transaction input and verifies the spec hash.
 *
 * @param walletProvider - The wallet provider.
 * @param deployment - The deployment.
 * @param ids - Bounty ids to look up.
 * @param maxChunks - Upper bound on getLogs requests.
 * @returns Map from id (decimal string) to verified spec object.
 */
export async function findSpecs(
  walletProvider: EvmWalletProvider,
  deployment: MadBountyDeployment,
  ids: bigint[],
  maxChunks = 200,
): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  if (ids.length === 0) return out;
  const client = walletProvider.getPublicClient();
  const wanted = new Set(ids.map(i => i.toString()));
  const found = new Map<string, { txHash: Hex; specHash: Hex }>();
  let to = await client.getBlockNumber();
  for (let i = 0; i < maxChunks && to >= deployment.deployBlock && found.size < wanted.size; i++) {
    const from =
      to - LOG_CHUNK_BLOCKS + 1n > deployment.deployBlock
        ? to - LOG_CHUNK_BLOCKS + 1n
        : deployment.deployBlock;
    const logs = await client.getLogs({
      address: deployment.core,
      event: POSTED_EVENT,
      args: { id: ids },
      fromBlock: from,
      toBlock: to,
    });
    for (const log of logs) {
      const args = log.args as { id?: bigint; specHash?: Hex };
      if (args.id === undefined || !args.specHash || !log.transactionHash) continue;
      const key = args.id.toString();
      if (wanted.has(key)) found.set(key, { txHash: log.transactionHash, specHash: args.specHash });
    }
    to = from - 1n;
  }
  for (const [key, { txHash, specHash }] of found) {
    try {
      const tx = await client.getTransaction({ hash: txHash });
      const spec = extractSpec(tx.input, specHash);
      if (spec) out.set(key, spec);
    } catch {
      // Spec lookup is best-effort; the bounty is still listed without a title.
    }
  }
  return out;
}
