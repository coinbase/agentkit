import { createMemoryX402SpendLedger, evaluateX402PreSignPolicy } from "./spendPolicy";

describe("x402 native spendPolicy and MemoryX402SpendLedger", () => {
  const SELLER_EVM = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C";
  const ATTACKER_EVM = "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef";
  const USDC_BASE_SEPOLIA = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";

  const baseChallenge = {
    scheme: "exact",
    network: "eip155:84532",
    asset: USDC_BASE_SEPOLIA,
    payTo: SELLER_EVM,
    amount: "10000",
  };

  it("enforces allowedPayTo with case-insensitive EVM matching and exact non-EVM matching", () => {
    const allowedEvm = evaluateX402PreSignPolicy(
      {
        url: "https://api.example.com/data",
        challenge: { ...baseChallenge, payTo: SELLER_EVM.toLowerCase() },
      },
      { allowedPayTo: [SELLER_EVM] },
    );
    expect(allowedEvm.allow).toBe(true);

    const blockedEvm = evaluateX402PreSignPolicy(
      {
        url: "https://api.example.com/data",
        challenge: { ...baseChallenge, payTo: ATTACKER_EVM },
      },
      { allowedPayTo: [SELLER_EVM] },
    );
    expect(blockedEvm.allow).toBe(false);
    if (!blockedEvm.allow) {
      expect(blockedEvm.code).toBe("untrusted_pay_to");
    }

    const solanaAddr = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
    const blockedSolanaCase = evaluateX402PreSignPolicy(
      {
        url: "https://api.example.com/data",
        challenge: { ...baseChallenge, payTo: solanaAddr.toLowerCase() },
      },
      { allowedPayTo: [solanaAddr] },
    );
    expect(blockedSolanaCase.allow).toBe(false);
  });

  it("enforces pinnedPayToByOrigin, allowedSchemes, allowedNetworks, and allowedAssets", () => {
    const mismatchPin = evaluateX402PreSignPolicy(
      {
        url: "https://api.example.com/paid",
        challenge: { ...baseChallenge, payTo: ATTACKER_EVM },
      },
      { pinnedPayToByOrigin: { "https://API.EXAMPLE.COM/": SELLER_EVM } },
    );
    expect(mismatchPin.allow).toBe(false);
    if (!mismatchPin.allow) {
      expect(mismatchPin.code).toBe("pinned_pay_to_mismatch");
    }

    const badScheme = evaluateX402PreSignPolicy(
      { url: "https://api.example.com/paid", challenge: baseChallenge },
      { allowedSchemes: ["upto"] },
    );
    expect(badScheme.allow).toBe(false);
    if (!badScheme.allow) {
      expect(badScheme.code).toBe("disallowed_scheme");
    }

    const badNetwork = evaluateX402PreSignPolicy(
      { url: "https://api.example.com/paid", challenge: baseChallenge },
      { allowedNetworks: ["eip155:8453"] },
    );
    expect(badNetwork.allow).toBe(false);
    if (!badNetwork.allow) {
      expect(badNetwork.code).toBe("disallowed_network");
    }

    const badAsset = evaluateX402PreSignPolicy(
      { url: "https://api.example.com/paid", challenge: baseChallenge },
      { allowedAssets: ["0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"] },
    );
    expect(badAsset.allow).toBe(false);
    if (!badAsset.allow) {
      expect(badAsset.code).toBe("disallowed_asset");
    }
  });

  it("blocks insecure remote HTTP while permitting localhost HTTP by default", () => {
    const remoteHttp = evaluateX402PreSignPolicy(
      { url: "http://api.example.com/paid", challenge: baseChallenge },
      {},
    );
    expect(remoteHttp.allow).toBe(false);
    if (!remoteHttp.allow) {
      expect(remoteHttp.code).toBe("insecure_transport");
    }

    const localHttp = evaluateX402PreSignPolicy(
      { url: "http://localhost:3000/paid", challenge: baseChallenge },
      {},
    );
    expect(localHttp.allow).toBe(true);
  });

  it("enforces reservation-safe per-origin rolling window and session caps", () => {
    const ledger = createMemoryX402SpendLedger();
    const policy = {
      maxPerCallAtomic: "15000",
      maxPerOriginWindowAtomic: "20000",
      windowMs: 60_000,
      maxSessionAtomic: "25000",
    };

    const r1 = evaluateX402PreSignPolicy(
      { url: "https://api.example.com/a", challenge: baseChallenge },
      policy,
      ledger,
      { nowMs: 1_000 },
    );
    expect(r1.allow).toBe(true);

    // Concurrent reservation before r1 commits counts toward both window and session caps
    const r2 = evaluateX402PreSignPolicy(
      { url: "https://api.example.com/a", challenge: baseChallenge },
      policy,
      ledger,
      { nowMs: 1_000 },
    );
    expect(r2.allow).toBe(true);

    const r3 = evaluateX402PreSignPolicy(
      { url: "https://api.example.com/a", challenge: baseChallenge },
      policy,
      ledger,
      { nowMs: 1_000 },
    );
    expect(r3.allow).toBe(false);
    if (!r3.allow) {
      expect(r3.code).toBe("origin_window_cap_exceeded");
    }

    if (r1.allow && r1.reservationId) {
      ledger.commit(r1.reservationId, 1_000);
    }
    if (r2.allow && r2.reservationId) {
      ledger.commit(r2.reservationId, 1_000);
    }

    // After rolling window expires, origin window resets, but session cap still blocks 10000 (20000 + 10000 > 25000)
    const r4 = evaluateX402PreSignPolicy(
      { url: "https://api.example.com/a", challenge: baseChallenge },
      policy,
      ledger,
      { nowMs: 70_000 },
    );
    expect(r4.allow).toBe(false);
    if (!r4.allow) {
      expect(r4.code).toBe("session_cap_exceeded");
    }
  });

  it("opens per-origin circuit breaker after consecutive failures and resets after cooldown or commit", () => {
    const ledger = createMemoryX402SpendLedger();
    const policy = {
      maxConsecutiveFailures: 2,
      cooldownMs: 30_000,
    };

    for (const ts of [1_000, 2_000]) {
      const dec = evaluateX402PreSignPolicy(
        { url: "https://flaky.example.com/pay", challenge: baseChallenge },
        policy,
        ledger,
        { nowMs: ts },
      );
      expect(dec.allow).toBe(true);
      if (dec.allow && dec.reservationId) {
        ledger.release(dec.reservationId, {
          recordFailure: true,
          failureReason: "http_500",
          retainOutlayInBudget: false,
          maxConsecutiveFailures: 2,
          cooldownMs: 30_000,
          nowMs: ts,
        });
      }
    }

    const blocked = evaluateX402PreSignPolicy(
      { url: "https://flaky.example.com/pay", challenge: baseChallenge },
      policy,
      ledger,
      { nowMs: 10_000 },
    );
    expect(blocked.allow).toBe(false);
    if (!blocked.allow) {
      expect(blocked.code).toBe("origin_circuit_open");
    }

    const afterCooldown = evaluateX402PreSignPolicy(
      { url: "https://flaky.example.com/pay", challenge: baseChallenge },
      policy,
      ledger,
      { nowMs: 35_000 },
    );
    expect(afterCooldown.allow).toBe(true);
    if (afterCooldown.allow && afterCooldown.reservationId) {
      ledger.commit(afterCooldown.reservationId, 35_000);
    }
    expect(ledger.snapshot().origins["https://flaky.example.com"].consecutiveFailures).toBe(0);
  });
});
