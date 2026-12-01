import {
  type Hex,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
  erc20Abi,
  hexToBytes,
  keccak256,
  stringToBytes,
  stringToHex,
} from "viem";
import { madBountyActionProvider, MadBountyActionProvider } from "./madBountyActionProvider";
import {
  CancelBountySchema,
  ClaimBountySchema,
  GetBountySchema,
  ListOpenBountiesSchema,
  PostBountySchema,
  SettleBountySchema,
  SubmitWorkSchema,
} from "./schemas";
import { MAD_BOUNTY_CORE_ABI, MAD_BOUNTY_DEPLOYMENTS, POSTED_EVENT } from "./constants";
import {
  appendTrailing,
  canonicalJson,
  extractSpec,
  minDepositFor,
  postedIdFromReceipt,
} from "./utils";
import { EvmWalletProvider } from "../../wallet-providers";
import { Network } from "../../network";

const MAINNET = MAD_BOUNTY_DEPLOYMENTS["base-mainnet"];
const CORE = MAINNET.core;
const USDC = MAINNET.usdc;
const ME = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const VERIFIER = "0x3333333333333333333333333333333333333333";
const ZERO = "0x0000000000000000000000000000000000000000";
const ZERO32 = `0x${"0".repeat(64)}` as Hex;
const TX = "0xabababababababababababababababababababababababababababababababab";
const NOW = Math.floor(Date.now() / 1000);

type BountyOverrides = Partial<{
  agent: string;
  verifier: string;
  claimAuthorizer: string;
  worker: string;
  reward: bigint;
  deposit: bigint;
  openUntil: bigint;
  deadline: bigint;
  rejectMode: number;
  state: number;
  evidenceHash: Hex;
}>;

/**
 * Builds a bounties(id) tuple.
 *
 * @param o - Field overrides.
 * @returns The tuple.
 */
function bountyTuple(o: BountyOverrides = {}) {
  return [
    o.agent ?? OTHER,
    o.verifier ?? VERIFIER,
    o.claimAuthorizer ?? ZERO,
    o.worker ?? ZERO,
    "0x4444444444444444444444444444444444444444",
    o.reward ?? 1_000_000n,
    o.deposit ?? 1_000_000n,
    21600,
    43200,
    o.openUntil ?? BigInt(NOW + 86400),
    o.deadline ?? 0n,
    false,
    o.rejectMode ?? 0,
    o.state ?? 1,
    o.evidenceHash ?? ZERO32,
  ] as const;
}

interface ReadState {
  bounties: Record<string, ReturnType<typeof bountyTuple>>;
  allowance: bigint;
  balance: bigint;
  feeBps: bigint;
  nextId: bigint;
}

/**
 * Creates a mocked EvmWalletProvider whose readContract answers from `state`.
 *
 * @param state - Contract state.
 * @param networkId - Network id.
 * @param publicClient - Optional public client mock.
 * @returns The mock wallet.
 */
function mockWallet(
  state: ReadState,
  networkId = "base-mainnet",
  publicClient: Record<string, jest.Mock> = {},
): jest.Mocked<EvmWalletProvider> {
  return {
    getAddress: jest.fn().mockReturnValue(ME),
    getNetwork: jest.fn().mockReturnValue({ protocolFamily: "evm", networkId }),
    readContract: jest.fn(async (p: { functionName: string; args?: readonly unknown[] }) => {
      switch (p.functionName) {
        case "bounties": {
          const id = String(p.args?.[0]);
          return state.bounties[id] ?? bountyTuple({ state: 0, agent: ZERO, verifier: ZERO });
        }
        case "feeBpsOf":
          return state.feeBps;
        case "nextId":
          return state.nextId;
        case "allowance":
          return state.allowance;
        case "balanceOf":
          return state.balance;
        default:
          throw new Error(`unexpected read ${p.functionName}`);
      }
    }),
    sendTransaction: jest.fn().mockResolvedValue(TX),
    waitForTransactionReceipt: jest.fn().mockResolvedValue({ status: "success", logs: [] }),
    getPublicClient: jest.fn().mockReturnValue(publicClient),
  } as unknown as jest.Mocked<EvmWalletProvider>;
}

/**
 * Default contract state.
 *
 * @param o - Overrides.
 * @returns The state.
 */
function defaultState(o: Partial<ReadState> = {}): ReadState {
  return {
    bounties: {},
    allowance: 0n,
    balance: 100_000_000n,
    feeBps: 500n,
    nextId: 1n,
    ...o,
  };
}

/**
 * Builds a Posted log as it appears in a receipt.
 *
 * @param id - Bounty id.
 * @param address - Emitting contract.
 * @returns The log.
 */
function postedLog(id: bigint, address: string = CORE) {
  const topics = encodeEventTopics({
    abi: [POSTED_EVENT],
    eventName: "Posted",
    args: { id, agent: ME, verifier: VERIFIER },
  });
  const data = encodeAbiParameters(
    [
      { type: "address" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint32" },
      { type: "uint32" },
      { type: "uint64" },
      { type: "uint8" },
      { type: "address" },
      { type: "bytes32" },
      { type: "bytes" },
    ],
    [
      "0x4444444444444444444444444444444444444444",
      5_000_000n,
      1_000_000n,
      86400,
      172800,
      BigInt(NOW + 1000),
      0,
      ZERO,
      ZERO32,
      "0x",
    ],
  );
  return {
    address,
    topics,
    data,
    blockNumber: 1n,
    transactionHash: TX,
    logIndex: 0,
    blockHash: ZERO32,
    transactionIndex: 0,
    removed: false,
  };
}

/**
 * Splits calldata at the last occurrence of a marker.
 *
 * @param data - Calldata.
 * @param magic - Marker.
 * @returns The payload text after the marker.
 */
function trailingText(data: Hex, magic: string): string {
  const hex = data.slice(2);
  const m = stringToHex(magic).slice(2);
  const at = hex.lastIndexOf(m);
  expect(at).toBeGreaterThan(0);
  return new TextDecoder().decode(hexToBytes(`0x${hex.slice(at + m.length)}`));
}

const validPost = {
  title: "Translate a README",
  instructions: "Translate README.md of repo X into French and post the result as a gist.",
  acceptanceCriteria: ["Every section is translated", "Gist URL is public"],
  rewardUsdc: "5",
  verifierAddress: VERIFIER,
  workWindowHours: 24,
  reviewWindowHours: 48,
  openDays: 30,
};

describe("MadBountyActionProvider network support", () => {
  const provider = new MadBountyActionProvider();

  it("supports base-mainnet and base-sepolia", () => {
    expect(
      provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-mainnet" } as Network),
    ).toBe(true);
    expect(
      provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-sepolia" } as Network),
    ).toBe(true);
  });

  it("rejects other networks", () => {
    expect(
      provider.supportsNetwork({ protocolFamily: "evm", networkId: "ethereum-mainnet" } as Network),
    ).toBe(false);
    expect(provider.supportsNetwork({ protocolFamily: "evm" } as Network)).toBe(false);
    expect(
      provider.supportsNetwork({ protocolFamily: "svm", networkId: "base-mainnet" } as Network),
    ).toBe(false);
  });

  it("exposes exactly the seven actions", () => {
    const names = provider
      .getActions(mockWallet(defaultState()))
      .map(a => a.name)
      .sort();
    expect(names).toEqual(
      [
        "MadBountyActionProvider_cancel_bounty",
        "MadBountyActionProvider_claim_bounty",
        "MadBountyActionProvider_get_bounty",
        "MadBountyActionProvider_list_open_bounties",
        "MadBountyActionProvider_post_bounty",
        "MadBountyActionProvider_settle_bounty",
        "MadBountyActionProvider_submit_work",
      ].sort(),
    );
  });
});

describe("Schemas", () => {
  it("validates bounty ids", () => {
    expect(GetBountySchema.safeParse({ bountyId: "21" }).success).toBe(true);
    expect(GetBountySchema.safeParse({ bountyId: "0" }).success).toBe(false);
    expect(GetBountySchema.safeParse({ bountyId: "-1" }).success).toBe(false);
    expect(GetBountySchema.safeParse({ bountyId: "abc" }).success).toBe(false);
    expect(GetBountySchema.safeParse({}).success).toBe(false);
    expect(ClaimBountySchema.safeParse({ bountyId: "1.5" }).success).toBe(false);
    expect(CancelBountySchema.safeParse({ bountyId: "7" }).success).toBe(true);
  });

  it("defaults and bounds list limit", () => {
    expect(ListOpenBountiesSchema.parse({}).limit).toBe(10);
    expect(ListOpenBountiesSchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(ListOpenBountiesSchema.safeParse({ limit: 51 }).success).toBe(false);
  });

  it("validates post inputs and applies defaults", () => {
    const parsed = PostBountySchema.parse({
      title: "Do X",
      instructions: "Do the thing X carefully.",
      acceptanceCriteria: ["X done"],
      rewardUsdc: "2.5",
      verifierAddress: VERIFIER,
    });
    expect(parsed.workWindowHours).toBe(24);
    expect(parsed.reviewWindowHours).toBe(48);
    expect(parsed.openDays).toBe(30);
    expect(parsed.depositUsdc).toBeUndefined();

    const bad = (o: Record<string, unknown>) =>
      PostBountySchema.safeParse({ ...validPost, ...o }).success;
    expect(bad({ rewardUsdc: "1.0000001" })).toBe(false);
    expect(bad({ rewardUsdc: "-1" })).toBe(false);
    expect(bad({ verifierAddress: "0x123" })).toBe(false);
    expect(bad({ verifierAddress: undefined })).toBe(false);
    expect(bad({ acceptanceCriteria: [] })).toBe(false);
    expect(bad({ reviewWindowHours: 11 })).toBe(false);
    expect(bad({ workWindowHours: 0.5 })).toBe(false);
    expect(bad({ openDays: 181 })).toBe(false);
    expect(bad({ title: "ab" })).toBe(false);
  });

  it("validates submit and settle inputs", () => {
    expect(SubmitWorkSchema.safeParse({ bountyId: "3", evidence: "" }).success).toBe(false);
    expect(SubmitWorkSchema.safeParse({ bountyId: "3", evidence: "https://x" }).success).toBe(true);
    expect(SettleBountySchema.safeParse({ bountyId: "3" }).success).toBe(false);
    expect(SettleBountySchema.safeParse({ bountyId: "3", accept: "yes" }).success).toBe(false);
    expect(SettleBountySchema.safeParse({ bountyId: "3", accept: false }).success).toBe(true);
  });
});

describe("utils", () => {
  it("computes the minimum deposit", () => {
    expect(minDepositFor(1_000_000n)).toBe(1_000_000n);
    expect(minDepositFor(50_000_000n)).toBe(1_000_000n);
    expect(minDepositFor(100_000_000n)).toBe(2_000_000n);
    expect(minDepositFor(1_000_000_000n)).toBe(20_000_000n);
  });

  it("serialises canonical JSON with sorted keys", () => {
    expect(canonicalJson({ b: 1, a: [true, null, "x"], c: undefined })).toBe(
      '{"a":[true,null,"x"],"b":1}',
    );
  });

  it("rejects empty or oversized trailing payloads", () => {
    expect(() => appendTrailing("0x", "MADBSPEC1", new Uint8Array())).toThrow("empty");
    expect(() => appendTrailing("0x", "MADBSPEC1", new Uint8Array(16 * 1024 + 1))).toThrow(
      "max is",
    );
  });

  it("extracts a spec only when the hash matches, even if the text contains the marker", () => {
    const json = JSON.stringify({ title: "has MADBSPEC1 inside" });
    const bytes = stringToBytes(json);
    const data = appendTrailing("0x1234", "MADBSPEC1", bytes);
    expect(extractSpec(data, keccak256(bytes))).toEqual({ title: "has MADBSPEC1 inside" });
    expect(extractSpec(data, ZERO32)).toBeUndefined();
    expect(extractSpec("0x1234", ZERO32)).toBeUndefined();
    const notJson = stringToBytes("not json");
    expect(
      extractSpec(appendTrailing("0x", "MADBSPEC1", notJson), keccak256(notJson)),
    ).toBeUndefined();
  });

  it("reads the bounty id from the core's Posted log only", () => {
    expect(postedIdFromReceipt({ logs: [postedLog(7n)] }, CORE)).toBe(7n);
    expect(postedIdFromReceipt({ logs: [postedLog(7n, OTHER)] }, CORE)).toBeUndefined();
    expect(postedIdFromReceipt(undefined, CORE)).toBeUndefined();
  });
});

describe("get_bounty", () => {
  const provider = madBountyActionProvider();

  it("describes an open bounty with the locked fee", async () => {
    const w = mockWallet(defaultState({ bounties: { "21": bountyTuple() } }));
    const res = await provider.getBounty(w, { bountyId: "21" });
    expect(res).toContain("MAD Bounty #21: Open");
    expect(res).toContain("Reward: 1 USDC (fee 5% = 0.05 USDC");
    expect(res).toContain("Worker deposit: 1 USDC");
    expect(res).toContain(`Verifier: ${VERIFIER}`);
    expect(res).toContain("Worker: none");
    expect(w.readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: CORE, functionName: "bounties", args: [21n] }),
    );
  });

  it("describes a submitted bounty with evidence and the review deadline", async () => {
    const w = mockWallet(
      defaultState({
        bounties: {
          "5": bountyTuple({
            state: 3,
            worker: ME,
            deadline: BigInt(NOW + 3600),
            evidenceHash: `0x${"1".repeat(64)}`,
            rejectMode: 1,
          }),
        },
      }),
    );
    const res = await provider.getBounty(w, { bountyId: "5" });
    expect(res).toContain("Submitted");
    expect(res).toContain("Current review deadline");
    expect(res).toContain("Evidence hash");
    expect(res).toContain("refund");
  });

  it("uses the Base Sepolia deployment on base-sepolia", async () => {
    const w = mockWallet(defaultState({ bounties: { "1": bountyTuple() } }), "base-sepolia");
    await provider.getBounty(w, { bountyId: "1" });
    expect(w.readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: MAD_BOUNTY_DEPLOYMENTS["base-sepolia"].core }),
    );
  });

  it("reports a missing bounty", async () => {
    const res = await provider.getBounty(mockWallet(defaultState()), { bountyId: "999" });
    expect(res).toContain("does not exist");
  });

  it("returns an error on unsupported networks", async () => {
    const res = await provider.getBounty(mockWallet(defaultState(), "ethereum-mainnet"), {
      bountyId: "1",
    });
    expect(res).toContain("Error reading bounty 1");
    expect(res).toContain("not deployed");
  });
});

describe("list_open_bounties", () => {
  const provider = madBountyActionProvider();

  it("lists open, unexpired bounties newest first with on-chain titles", async () => {
    const spec = canonicalJson({ title: "Fix a typo" });
    const specBytes = stringToBytes(spec);
    const specHash = keccak256(specBytes);
    const input = appendTrailing("0x75c5b03f", "MADBSPEC1", specBytes);
    const publicClient = {
      getBlockNumber: jest.fn().mockResolvedValue(MAINNET.deployBlock + 15_000n),
      getLogs: jest
        .fn()
        .mockResolvedValueOnce([{ args: { id: 3n, specHash }, transactionHash: TX }])
        .mockResolvedValue([]),
      getTransaction: jest.fn().mockResolvedValue({ input }),
    };
    const w = mockWallet(
      defaultState({
        nextId: 5n,
        bounties: {
          "4": bountyTuple({ state: 2 }),
          "3": bountyTuple({ reward: 5_000_000n }),
          "2": bountyTuple({ openUntil: BigInt(NOW - 10) }),
          "1": bountyTuple({ claimAuthorizer: OTHER }),
        },
      }),
      "base-mainnet",
      publicClient,
    );
    const res = await provider.listOpenBounties(w, { limit: 10 });
    expect(res).toContain("Open MAD Bounties (2)");
    expect(res).toContain('#3 "Fix a typo": reward 5 USDC');
    expect(res).toContain("#1: reward 1 USDC");
    expect(res).toContain("gated");
    expect(res).not.toContain("#4");
    expect(res).not.toContain("#2");
    expect(res.indexOf("#3")).toBeLessThan(res.indexOf("#1"));
    // Two chunks of at most 10,000 blocks down to the deploy block.
    expect(publicClient.getLogs).toHaveBeenCalledTimes(2);
    const first = publicClient.getLogs.mock.calls[0][0];
    expect(first.toBlock - first.fromBlock).toBe(9_999n);
    expect(publicClient.getLogs.mock.calls[1][0].fromBlock).toBe(MAINNET.deployBlock);
  });

  it("respects the limit", async () => {
    const publicClient = {
      getBlockNumber: jest.fn().mockResolvedValue(MAINNET.deployBlock),
      getLogs: jest.fn().mockResolvedValue([]),
      getTransaction: jest.fn(),
    };
    const w = mockWallet(
      defaultState({ nextId: 4n, bounties: { "3": bountyTuple(), "2": bountyTuple() } }),
      "base-mainnet",
      publicClient,
    );
    const res = await provider.listOpenBounties(w, { limit: 1 });
    expect(res).toContain("Open MAD Bounties (1)");
    expect(res).toContain("#3");
    expect(res).not.toContain("#2");
  });

  it("still lists bounties when log lookup fails", async () => {
    const publicClient = {
      getBlockNumber: jest.fn().mockRejectedValue(new Error("rpc down")),
    };
    const w = mockWallet(
      defaultState({ nextId: 2n, bounties: { "1": bountyTuple() } }),
      "base-mainnet",
      publicClient,
    );
    const res = await provider.listOpenBounties(w, { limit: 5 });
    expect(res).toContain("#1: reward 1 USDC");
  });

  it("reports when nothing is open", async () => {
    const res = await provider.listOpenBounties(mockWallet(defaultState()), { limit: 5 });
    expect(res).toBe("No open MAD Bounties found.");
  });

  it("returns an error when reads fail", async () => {
    const w = mockWallet(defaultState());
    w.readContract.mockRejectedValueOnce(new Error("boom"));
    const res = await provider.listOpenBounties(w, { limit: 5 });
    expect(res).toContain("Error listing open bounties");
  });
});

describe("post_bounty", () => {
  const provider = madBountyActionProvider();

  it("approves the reward, posts with the spec appended and returns the id", async () => {
    const w = mockWallet(defaultState());
    w.waitForTransactionReceipt
      .mockResolvedValueOnce({ status: "success", logs: [] })
      .mockResolvedValueOnce({ status: "success", logs: [postedLog(47n)] });

    const res = await provider.postBounty(w, { ...validPost });
    expect(res).toContain("Posted MAD Bounty #47");
    expect(res).toContain("USDC approve tx");
    expect(res).toContain(`Post tx: ${TX}`);

    expect(w.sendTransaction).toHaveBeenCalledTimes(2);
    const approve = w.sendTransaction.mock.calls[0][0];
    expect(approve.to).toBe(USDC);
    expect(approve.data).toBe(
      encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [CORE, 5_000_000n] }),
    );

    const post = w.sendTransaction.mock.calls[1][0];
    expect(post.to).toBe(CORE);
    const data = post.data as Hex;
    expect(data.startsWith("0x75c5b03f")).toBe(true);
    const decoded = decodeFunctionData({ abi: MAD_BOUNTY_CORE_ABI, data });
    expect(decoded.functionName).toBe("post");
    const p = (decoded.args as unknown as readonly [Record<string, unknown>])[0];
    expect(p.verifier).toBe(VERIFIER);
    expect(p.claimAuthorizer).toBe(ZERO);
    expect(p.reward).toBe(5_000_000n);
    expect(p.deposit).toBe(1_000_000n);
    expect(p.workWindow).toBe(86400);
    expect(p.reviewWindow).toBe(172800);
    expect(p.rejectMode).toBe(0);
    expect(p.encKey).toBe("0x");
    expect(p.verifierInit).toBe("0x");
    const openUntil = Number(p.openUntil);
    expect(openUntil).toBeGreaterThan(NOW + 29 * 86400);
    expect(openUntil).toBeLessThanOrEqual(NOW + 31 * 86400);

    const specText = trailingText(data, "MADBSPEC1");
    expect(keccak256(stringToBytes(specText))).toBe(p.specHash);
    const spec = JSON.parse(specText);
    expect(spec.specVersion).toBe("madb-spec/1");
    expect(spec.title).toBe(validPost.title);
    expect(spec.acceptanceCriteria).toHaveLength(2);
    expect(spec.acceptanceCriteria[0]).toEqual({
      id: "c1",
      description: "Every section is translated",
      required: true,
    });
    expect(spec.verifier).toEqual({ type: "eoa", address: VERIFIER, independentOfAgent: true });
  });

  it("skips approve when allowance suffices and marks a self-verified spec", async () => {
    const w = mockWallet(defaultState({ allowance: 10_000_000n }));
    const res = await provider.postBounty(w, { ...validPost, verifierAddress: ME });
    expect(w.sendTransaction).toHaveBeenCalledTimes(1);
    expect(res).not.toContain("approve tx");
    expect(res).toContain("(this wallet)");
    expect(res).toContain("Could not read the bounty id");
    const spec = JSON.parse(
      trailingText(w.sendTransaction.mock.calls[0][0].data as Hex, "MADBSPEC1"),
    );
    expect(spec.verifier.type).toBe("self");
  });

  it("uses an explicit deposit and caps openDays below the on-chain maximum", async () => {
    const w = mockWallet(defaultState({ allowance: 10_000_000n }));
    await provider.postBounty(w, { ...validPost, depositUsdc: "3", openDays: 180 });
    const decoded = decodeFunctionData({
      abi: MAD_BOUNTY_CORE_ABI,
      data: w.sendTransaction.mock.calls[0][0].data as Hex,
    });
    const p = (decoded.args as unknown as readonly [Record<string, bigint>])[0];
    expect(p.deposit).toBe(3_000_000n);
    expect(Number(p.openUntil)).toBeLessThan(NOW + 180 * 86400);
  });

  it.each([
    [{ rewardUsdc: "0.5" }, "Reward must be between"],
    [{ rewardUsdc: "1001" }, "Reward must be between"],
    [{ depositUsdc: "0.5" }, "Deposit must be between"],
    [{ rewardUsdc: "100", depositUsdc: "1.5" }, "Deposit must be between 2 USDC"],
    [{ depositUsdc: "6" }, "Deposit must be between"],
    [{ verifierAddress: ZERO }, "zero address"],
    [{ verifierAddress: CORE }, "core or USDC"],
    [
      { verifierAddress: MAINNET.adapters.FallbackVerifier },
      "FallbackVerifier is a verifier adapter",
    ],
  ])("rejects invalid input %j", async (override, message) => {
    const w = mockWallet(defaultState());
    const res = await provider.postBounty(w, { ...validPost, ...override });
    expect(res).toContain("Error");
    expect(res).toContain(message);
    expect(w.sendTransaction).not.toHaveBeenCalled();
  });

  it("refuses when the wallet lacks USDC", async () => {
    const w = mockWallet(defaultState({ balance: 1_000_000n }));
    const res = await provider.postBounty(w, { ...validPost });
    expect(res).toContain("Insufficient USDC");
    expect(w.sendTransaction).not.toHaveBeenCalled();
  });

  it("reports a reverted post", async () => {
    const w = mockWallet(defaultState({ allowance: 10_000_000n }));
    w.waitForTransactionReceipt.mockResolvedValueOnce({ status: "reverted", logs: [] });
    const res = await provider.postBounty(w, { ...validPost });
    expect(res).toContain("reverted");
  });

  it("returns an error when sending fails", async () => {
    const w = mockWallet(defaultState({ allowance: 10_000_000n }));
    w.sendTransaction.mockRejectedValueOnce(new Error("user rejected"));
    const res = await provider.postBounty(w, { ...validPost });
    expect(res).toContain("Error posting bounty");
    expect(res).toContain("user rejected");
  });
});

describe("claim_bounty", () => {
  const provider = madBountyActionProvider();

  it("approves the deposit and claims", async () => {
    const w = mockWallet(defaultState({ bounties: { "9": bountyTuple({ deposit: 2_000_000n }) } }));
    const res = await provider.claimBounty(w, { bountyId: "9" });
    expect(res).toContain("Claimed MAD Bounty #9");
    expect(res).toContain("Deposit 2 USDC locked");
    expect(w.sendTransaction).toHaveBeenCalledTimes(2);
    expect(w.sendTransaction.mock.calls[0][0]).toEqual({
      to: USDC,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [CORE, 2_000_000n],
      }),
    });
    expect(w.sendTransaction.mock.calls[1][0]).toEqual({
      to: CORE,
      data: encodeFunctionData({
        abi: MAD_BOUNTY_CORE_ABI,
        functionName: "claim",
        args: [9n, 0n, "0x"],
      }),
    });
  });

  it("skips approve when allowance suffices", async () => {
    const w = mockWallet(defaultState({ allowance: 5_000_000n, bounties: { "9": bountyTuple() } }));
    const res = await provider.claimBounty(w, { bountyId: "9" });
    expect(w.sendTransaction).toHaveBeenCalledTimes(1);
    expect(res).not.toContain("approve tx");
  });

  it.each([
    [bountyTuple({ state: 2 }), "is Claimed, not Open"],
    [bountyTuple({ state: 0 }), "is None, not Open"],
    [bountyTuple({ openUntil: BigInt(NOW - 1) }), "stopped accepting claims"],
    [bountyTuple({ claimAuthorizer: OTHER }), "gated by claim authorizer"],
  ])("refuses unclaimable bounties (%#)", async (tuple, message) => {
    const w = mockWallet(defaultState({ bounties: { "9": tuple } }));
    const res = await provider.claimBounty(w, { bountyId: "9" });
    expect(res).toContain(message);
    expect(w.sendTransaction).not.toHaveBeenCalled();
  });

  it("refuses when the wallet lacks USDC for the deposit", async () => {
    const w = mockWallet(defaultState({ balance: 0n, bounties: { "9": bountyTuple() } }));
    const res = await provider.claimBounty(w, { bountyId: "9" });
    expect(res).toContain("Insufficient USDC");
    expect(w.sendTransaction).not.toHaveBeenCalled();
  });

  it("reports a reverted claim and send errors", async () => {
    const w = mockWallet(defaultState({ allowance: 5_000_000n, bounties: { "9": bountyTuple() } }));
    w.waitForTransactionReceipt.mockResolvedValueOnce({ status: "reverted" });
    expect(await provider.claimBounty(w, { bountyId: "9" })).toContain("reverted");
    w.sendTransaction.mockRejectedValueOnce(new Error("nonce"));
    expect(await provider.claimBounty(w, { bountyId: "9" })).toContain(
      "Error claiming bounty 9: Error: nonce",
    );
  });
});

describe("submit_work", () => {
  const provider = madBountyActionProvider();
  const claimed = () => bountyTuple({ state: 2, worker: ME, deadline: BigInt(NOW + 3600) });

  it("submits the evidence hash with the evidence appended to calldata", async () => {
    const w = mockWallet(defaultState({ bounties: { "8": claimed() } }));
    const evidence = "Gist: https://gist.github.com/x/1 — done ✅";
    const res = await provider.submitWork(w, { bountyId: "8", evidence });
    const evidenceHash = keccak256(stringToBytes(evidence));
    expect(res).toContain(`Evidence hash ${evidenceHash}`);
    const sent = w.sendTransaction.mock.calls[0][0];
    expect(sent.to).toBe(CORE);
    const data = sent.data as Hex;
    const decoded = decodeFunctionData({ abi: MAD_BOUNTY_CORE_ABI, data });
    expect(decoded.functionName).toBe("submit");
    expect(decoded.args).toEqual([8n, evidenceHash]);
    expect(
      data.startsWith(
        encodeFunctionData({
          abi: MAD_BOUNTY_CORE_ABI,
          functionName: "submit",
          args: [8n, evidenceHash],
        }),
      ),
    ).toBe(true);
    expect(trailingText(data, "MADBEVID1")).toBe(evidence);
  });

  it.each([
    [bountyTuple({ state: 1 }), "is Open, not Claimed"],
    [bountyTuple({ state: 2, worker: OTHER, deadline: BigInt(NOW + 3600) }), "was claimed by"],
    [bountyTuple({ state: 2, worker: ME, deadline: BigInt(NOW - 60) }), "work deadline"],
  ])("refuses invalid submissions (%#)", async (tuple, message) => {
    const w = mockWallet(defaultState({ bounties: { "8": tuple } }));
    const res = await provider.submitWork(w, { bountyId: "8", evidence: "x" });
    expect(res).toContain(message);
    expect(w.sendTransaction).not.toHaveBeenCalled();
  });

  it("refuses evidence over 16 KB", async () => {
    const w = mockWallet(defaultState({ bounties: { "8": claimed() } }));
    const res = await provider.submitWork(w, { bountyId: "8", evidence: "€".repeat(6000) });
    expect(res).toContain("Error submitting work for bounty 8");
    expect(w.sendTransaction).not.toHaveBeenCalled();
  });

  it("reports a reverted submit", async () => {
    const w = mockWallet(defaultState({ bounties: { "8": claimed() } }));
    w.waitForTransactionReceipt.mockResolvedValueOnce({ status: "reverted" });
    expect(await provider.submitWork(w, { bountyId: "8", evidence: "x" })).toContain("reverted");
  });
});

describe("settle_bounty", () => {
  const provider = madBountyActionProvider();
  const submitted = (o: BountyOverrides = {}) =>
    bountyTuple({
      state: 3,
      verifier: ME,
      worker: OTHER,
      deadline: BigInt(NOW + 3600),
      ...o,
    });

  it("accepts as the verifier", async () => {
    const w = mockWallet(defaultState({ bounties: { "6": submitted() } }));
    const res = await provider.settleBounty(w, { bountyId: "6", accept: true });
    expect(res).toContain("Accepted MAD Bounty #6");
    expect(w.sendTransaction).toHaveBeenCalledWith({
      to: CORE,
      data: encodeFunctionData({
        abi: MAD_BOUNTY_CORE_ABI,
        functionName: "settle",
        args: [6n, true],
      }),
    });
  });

  it("rejects as the verifier and warns about the burn", async () => {
    const w = mockWallet(defaultState({ bounties: { "6": submitted() } }));
    const res = await provider.settleBounty(w, { bountyId: "6", accept: false });
    expect(res).toContain("Rejected MAD Bounty #6");
    expect(res).toContain("burned");
    expect(w.sendTransaction.mock.calls[0][0].data).toBe(
      encodeFunctionData({ abi: MAD_BOUNTY_CORE_ABI, functionName: "settle", args: [6n, false] }),
    );
  });

  it("describes a refund-mode reject", async () => {
    const w = mockWallet(defaultState({ bounties: { "6": submitted({ rejectMode: 1 }) } }));
    const res = await provider.settleBounty(w, { bountyId: "6", accept: false });
    expect(res).toContain("refund mode");
  });

  it.each([
    [submitted({ state: 2 }), "is Claimed, not Submitted"],
    [submitted({ verifier: OTHER }), "Only the verifier"],
    [submitted({ deadline: BigInt(NOW - 60) }), "review deadline"],
  ])("refuses invalid settles (%#)", async (tuple, message) => {
    const w = mockWallet(defaultState({ bounties: { "6": tuple } }));
    const res = await provider.settleBounty(w, { bountyId: "6", accept: true });
    expect(res).toContain(message);
    expect(w.sendTransaction).not.toHaveBeenCalled();
  });

  it("reports reverts and errors", async () => {
    const w = mockWallet(defaultState({ bounties: { "6": submitted() } }));
    w.waitForTransactionReceipt.mockResolvedValueOnce({ status: "reverted" });
    expect(await provider.settleBounty(w, { bountyId: "6", accept: true })).toContain("reverted");
    w.sendTransaction.mockRejectedValueOnce(new Error("x"));
    expect(await provider.settleBounty(w, { bountyId: "6", accept: true })).toContain(
      "Error settling bounty 6",
    );
  });
});

describe("cancel_bounty", () => {
  const provider = madBountyActionProvider();

  it("cancels an open bounty posted by this wallet", async () => {
    const w = mockWallet(defaultState({ bounties: { "4": bountyTuple({ agent: ME }) } }));
    const res = await provider.cancelBounty(w, { bountyId: "4" });
    expect(res).toContain("Cancelled MAD Bounty #4. Reward 1 USDC returned");
    expect(w.sendTransaction).toHaveBeenCalledWith({
      to: CORE,
      data: encodeFunctionData({ abi: MAD_BOUNTY_CORE_ABI, functionName: "cancel", args: [4n] }),
    });
  });

  it.each([
    [bountyTuple({ agent: ME, state: 2 }), "is Claimed, not Open"],
    [bountyTuple({ agent: OTHER }), "Only the poster"],
  ])("refuses invalid cancels (%#)", async (tuple, message) => {
    const w = mockWallet(defaultState({ bounties: { "4": tuple } }));
    const res = await provider.cancelBounty(w, { bountyId: "4" });
    expect(res).toContain(message);
    expect(w.sendTransaction).not.toHaveBeenCalled();
  });

  it("reports reverts and errors", async () => {
    const w = mockWallet(defaultState({ bounties: { "4": bountyTuple({ agent: ME }) } }));
    w.waitForTransactionReceipt.mockResolvedValueOnce({ status: "reverted" });
    expect(await provider.cancelBounty(w, { bountyId: "4" })).toContain("reverted");
    w.sendTransaction.mockRejectedValueOnce(new Error("x"));
    expect(await provider.cancelBounty(w, { bountyId: "4" })).toContain(
      "Error cancelling bounty 4",
    );
  });
});
