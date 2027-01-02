/** Input type accepted for atomic integer amounts in spend policies. */
export type AtomicAmountInput = bigint | number | string;

/**
 * Deterministic pre-sign spend policy evaluated against live x402 payment challenges
 * before any wallet signature is created.
 */
export interface X402SpendPolicy {
  /** Explicit allowlist of authorized recipient (`payTo`) addresses. */
  allowedPayTo?: string[];

  /**
   * Per-origin pinned recipient (`payTo`) address or list of addresses.
   * Prevents silent recipient swaps on trusted origins.
   */
  pinnedPayToByOrigin?: Record<string, string | string[]>;

  /** Allowed x402 payment schemes (for example, `["exact"]`). */
  allowedSchemes?: string[];

  /** Allowed x402 network identifiers (v1 names or v2 CAIP-2 IDs). */
  allowedNetworks?: string[];

  /** Allowed asset addresses or identifiers. */
  allowedAssets?: string[];

  /** Maximum allowed payment amount per call in atomic units. */
  maxPerCallAtomic?: AtomicAmountInput;

  /** Maximum cumulative spend per origin within `windowMs` in atomic units. */
  maxPerOriginWindowAtomic?: AtomicAmountInput;

  /** Rolling window duration in milliseconds for `maxPerOriginWindowAtomic`. Default: 3,600,000 (1 hour). */
  windowMs?: number;

  /** Maximum cumulative spend across all origins for the ledger lifetime in atomic units. */
  maxSessionAtomic?: AtomicAmountInput;

  /**
   * Allow plain HTTP for loopback origins (`localhost`, `127.0.0.1`, `[::1]`).
   * Default: true.
   */
  allowLoopbackHttp?: boolean;

  /**
   * Allow plain HTTP for non-loopback remote origins.
   * Default: false.
   */
  allowInsecureHttp?: boolean;

  /**
   * Consecutive delivery failures for an origin before opening a temporary cooldown circuit breaker.
   * Set to `0` to disable cooldowns. Default: 3.
   */
  maxConsecutiveFailures?: number;

  /** Cooldown duration in milliseconds after tripping `maxConsecutiveFailures`. Default: 300,000 (5 minutes). */
  cooldownMs?: number;
}

/** Normalized live x402 payment challenge evaluated by pre-sign policy checks. */
export interface NormalizedX402Challenge {
  scheme: string;
  network: string;
  asset: string;
  payTo: string;
  amountAtomic: bigint;
}

/** Options passed when releasing a spend reservation. */
export interface X402SpendReleaseOptions {
  /** Whether to record a failure against the origin's circuit breaker. */
  recordFailure?: boolean;

  /** Optional diagnostic reason for the failure. */
  failureReason?: string;

  /**
   * Keep the reserved amount counted toward committed spend (for example, when payment
   * settled on an HTTP error or settlement status is unknown after signing).
   */
  retainOutlayInBudget?: boolean;

  /** Override consecutive failure threshold for circuit-breaker cooldowns. */
  maxConsecutiveFailures?: number;

  /** Override cooldown duration in milliseconds. */
  cooldownMs?: number;

  /** Optional timestamp override in milliseconds since epoch. */
  nowMs?: number;
}

/** Cooldown status for a service origin. */
export interface X402OriginCooldownState {
  inCooldown: boolean;
  retryAfterMs: number;
  lastFailureReason: string | null;
}

/** Per-origin state snapshot returned by `X402SpendLedger.snapshot()`. */
export interface X402OriginLedgerSnapshot {
  committedAtomic: bigint;
  consecutiveFailures: number;
  cooldownUntilMs: number | null;
  lastFailureReason: string | null;
}

/** Point-in-time snapshot of spend ledger accounting. */
export interface X402SpendLedgerSnapshot {
  committedSessionAtomic: bigint;
  reservedSessionAtomic: bigint;
  activeReservations: number;
  origins: Record<string, X402OriginLedgerSnapshot>;
}

/** Reservation-safe spend and failure circuit-breaker ledger shared across x402 requests. */
export interface X402SpendLedger {
  /** Checks whether an origin is currently in failure cooldown. */
  isOriginInCooldown(origin: string, nowMs?: number): X402OriginCooldownState;

  /** Returns committed plus active reserved spend for an origin within a rolling window. */
  getOriginWindowSpend(origin: string, windowMs: number, nowMs?: number): bigint;

  /** Returns total committed plus active reserved spend across the session. */
  getSessionSpend(): bigint;

  /** Reserves budget before signing and returns a unique reservation ID. */
  reserve(params: { origin: string; amountAtomic: bigint; nowMs?: number }): string;

  /** Commits an active reservation after a successful delivery and resets origin failures. */
  commit(reservationId: string, nowMs?: number): boolean;

  /** Releases an active reservation on error or abort, optionally retaining budget or recording failure. */
  release(reservationId: string, options?: X402SpendReleaseOptions): boolean;

  /** Returns a read-only snapshot of session and per-origin spend accounting. */
  snapshot(): X402SpendLedgerSnapshot;
}

/** Result returned by `evaluateX402PreSignPolicy`. */
export type X402PreSignDecision =
  | {
      allow: true;
      reservationId: string | null;
      origin: string;
      challenge: NormalizedX402Challenge;
    }
  | {
      allow: false;
      code: string;
      reason: string;
      origin: string | null;
      challenge: NormalizedX402Challenge | null;
    };

const DEFAULT_WINDOW_MS = 3_600_000;
const DEFAULT_MAX_CONSECUTIVE_FAILURES = 3;
const DEFAULT_COOLDOWN_MS = 300_000;
const EVM_ADDRESS_REGEX = /^0x[0-9a-fA-F]{40}$/;

/**
 * Normalizes an address for comparison (case-insensitive for EVM 0x addresses, exact otherwise).
 *
 * @param address - The address string to normalize
 * @returns Normalized address string
 */
function normalizeAddress(address: string): string {
  const trimmed = address.trim();
  return EVM_ADDRESS_REGEX.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

/**
 * Compares two recipient or asset addresses with chain-appropriate case sensitivity.
 *
 * @param left - First address
 * @param right - Second address
 * @returns True if the addresses match
 */
function addressesMatch(left: string, right: string): boolean {
  return normalizeAddress(left) === normalizeAddress(right);
}

/**
 * Parses a non-negative integer atomic amount from bigint, safe integer number, or decimal string.
 *
 * @param value - Value to parse
 * @returns Parsed non-negative bigint, or null if invalid
 */
function parseNonNegativeAtomic(value: unknown): bigint | null {
  if (typeof value === "bigint") {
    return value >= 0n ? value : null;
  }
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      return BigInt(trimmed);
    }
  }
  return null;
}

/**
 * Normalizes a URL or origin string into a lowercase `scheme://host[:port]` origin key.
 *
 * @param value - URL or origin string
 * @returns Normalized origin string, or null if invalid
 */
function normalizeOriginKey(value: string): string | null {
  try {
    return new URL(value.trim()).origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Checks whether a URL hostname refers to a local loopback interface.
 *
 * @param hostname - Parsed URL hostname
 * @returns True if loopback
 */
function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "[::1]" ||
    normalized === "::1"
  );
}

interface ActiveReservationRecord {
  origin: string;
  amountAtomic: bigint;
  createdAtMs: number;
}

interface OriginLedgerRecord {
  committedAtomic: bigint;
  entries: Array<{ amountAtomic: bigint; timestampMs: number }>;
  consecutiveFailures: number;
  cooldownUntilMs: number | null;
  lastFailureReason: string | null;
}

/**
 * In-memory reservation-safe spend ledger and per-origin circuit breaker for x402 payments.
 */
export class MemoryX402SpendLedger implements X402SpendLedger {
  private committedSessionAtomic = 0n;
  private reservedSessionAtomic = 0n;
  private nextReservationSeq = 1;
  private readonly reservations = new Map<string, ActiveReservationRecord>();
  private readonly origins = new Map<string, OriginLedgerRecord>();

  /**
   * Checks whether an origin is currently in failure cooldown.
   *
   * @param origin - Normalized lowercase service origin
   * @param nowMs - Optional timestamp override in milliseconds
   * @returns Cooldown state for the origin
   */
  public isOriginInCooldown(origin: string, nowMs = Date.now()): X402OriginCooldownState {
    const key = origin.toLowerCase();
    const state = this.origins.get(key);
    if (!state || state.cooldownUntilMs === null) {
      return {
        inCooldown: false,
        retryAfterMs: 0,
        lastFailureReason: state?.lastFailureReason ?? null,
      };
    }
    const remaining = state.cooldownUntilMs - nowMs;
    if (remaining <= 0) {
      state.cooldownUntilMs = null;
      return { inCooldown: false, retryAfterMs: 0, lastFailureReason: state.lastFailureReason };
    }
    return {
      inCooldown: true,
      retryAfterMs: remaining,
      lastFailureReason: state.lastFailureReason,
    };
  }

  /**
   * Returns committed plus active reserved spend for an origin within a rolling time window.
   *
   * @param origin - Normalized lowercase service origin
   * @param windowMs - Rolling window duration in milliseconds
   * @param nowMs - Optional timestamp override in milliseconds
   * @returns Total atomic spend in the active window
   */
  public getOriginWindowSpend(origin: string, windowMs: number, nowMs = Date.now()): bigint {
    const key = origin.toLowerCase();
    const cutoff = nowMs - Math.max(0, windowMs);
    let total = 0n;

    const state = this.origins.get(key);
    if (state) {
      for (const entry of state.entries) {
        if (entry.timestampMs >= cutoff) {
          total += entry.amountAtomic;
        }
      }
    }

    for (const reservation of this.reservations.values()) {
      if (reservation.origin === key) {
        total += reservation.amountAtomic;
      }
    }

    return total;
  }

  /**
   * Returns cumulative committed plus active reserved spend across the session.
   *
   * @returns Total atomic session spend
   */
  public getSessionSpend(): bigint {
    return this.committedSessionAtomic + this.reservedSessionAtomic;
  }

  /**
   * Reserves budget before signing and returns a unique reservation ID.
   *
   * @param params - Origin, atomic amount, and optional timestamp
   * @param params.origin - Normalized lowercase service origin
   * @param params.amountAtomic - Non-negative atomic amount to reserve
   * @param params.nowMs - Optional timestamp override in milliseconds
   * @returns Unique reservation identifier
   */
  public reserve(params: { origin: string; amountAtomic: bigint; nowMs?: number }): string {
    if (params.amountAtomic < 0n) {
      throw new Error("Reservation amount must be non-negative");
    }
    const key = params.origin.toLowerCase();
    const nowMs = params.nowMs ?? Date.now();
    const reservationId = `x402-res-${this.nextReservationSeq++}`;
    this.reservations.set(reservationId, {
      origin: key,
      amountAtomic: params.amountAtomic,
      createdAtMs: nowMs,
    });
    this.reservedSessionAtomic += params.amountAtomic;
    this.getOrCreateOrigin(key);
    return reservationId;
  }

  /**
   * Commits an active reservation after successful delivery and resets origin failure state.
   *
   * @param reservationId - Reservation ID returned by `reserve`
   * @param nowMs - Optional timestamp override in milliseconds
   * @returns True if the reservation was active and committed
   */
  public commit(reservationId: string, nowMs = Date.now()): boolean {
    const reservation = this.reservations.get(reservationId);
    if (!reservation) {
      return false;
    }
    this.reservations.delete(reservationId);
    this.reservedSessionAtomic -= reservation.amountAtomic;
    this.committedSessionAtomic += reservation.amountAtomic;

    const state = this.getOrCreateOrigin(reservation.origin);
    state.committedAtomic += reservation.amountAtomic;
    state.entries.push({ amountAtomic: reservation.amountAtomic, timestampMs: nowMs });
    state.consecutiveFailures = 0;
    state.cooldownUntilMs = null;
    state.lastFailureReason = null;
    return true;
  }

  /**
   * Releases an active reservation, optionally retaining outlay in budget and/or recording failure.
   *
   * @param reservationId - Reservation ID returned by `reserve`
   * @param options - Optional retention and circuit-breaker parameters
   * @returns True if the reservation was active and released
   */
  public release(reservationId: string, options: X402SpendReleaseOptions = {}): boolean {
    const reservation = this.reservations.get(reservationId);
    if (!reservation) {
      return false;
    }
    const nowMs = options.nowMs ?? Date.now();
    this.reservations.delete(reservationId);
    this.reservedSessionAtomic -= reservation.amountAtomic;

    const state = this.getOrCreateOrigin(reservation.origin);
    if (options.retainOutlayInBudget) {
      this.committedSessionAtomic += reservation.amountAtomic;
      state.committedAtomic += reservation.amountAtomic;
      state.entries.push({ amountAtomic: reservation.amountAtomic, timestampMs: nowMs });
    }

    if (options.recordFailure) {
      state.consecutiveFailures += 1;
      state.lastFailureReason = options.failureReason ?? "delivery_failure";
      const threshold = options.maxConsecutiveFailures ?? DEFAULT_MAX_CONSECUTIVE_FAILURES;
      const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
      if (threshold > 0 && cooldownMs > 0 && state.consecutiveFailures >= threshold) {
        state.cooldownUntilMs = nowMs + cooldownMs;
      }
    }

    return true;
  }

  /**
   * Returns a read-only point-in-time snapshot of spend accounting.
   *
   * @returns Ledger snapshot
   */
  public snapshot(): X402SpendLedgerSnapshot {
    const origins: Record<string, X402OriginLedgerSnapshot> = {};
    for (const [origin, state] of this.origins.entries()) {
      origins[origin] = {
        committedAtomic: state.committedAtomic,
        consecutiveFailures: state.consecutiveFailures,
        cooldownUntilMs: state.cooldownUntilMs,
        lastFailureReason: state.lastFailureReason,
      };
    }
    return {
      committedSessionAtomic: this.committedSessionAtomic,
      reservedSessionAtomic: this.reservedSessionAtomic,
      activeReservations: this.reservations.size,
      origins,
    };
  }

  /**
   * Looks up or initializes the state record for a normalized origin.
   *
   * @param origin - Normalized lowercase origin
   * @returns Mutable origin state record
   */
  private getOrCreateOrigin(origin: string): OriginLedgerRecord {
    let record = this.origins.get(origin);
    if (!record) {
      record = {
        committedAtomic: 0n,
        entries: [],
        consecutiveFailures: 0,
        cooldownUntilMs: null,
        lastFailureReason: null,
      };
      this.origins.set(origin, record);
    }
    return record;
  }
}

/**
 * Creates a new in-memory reservation-safe spend ledger.
 *
 * @returns A fresh `MemoryX402SpendLedger` instance
 */
export function createMemoryX402SpendLedger(): MemoryX402SpendLedger {
  return new MemoryX402SpendLedger();
}

/**
 * Evaluates a live x402 payment challenge against an `X402SpendPolicy` before signing
 * and reserves budget atomically in the supplied `X402SpendLedger`.
 *
 * @param input - Request URL and live x402 payment requirement object
 * @param input.url - Target request URL
 * @param input.challenge - Selected x402 payment requirement from the live 402 response
 * @param policy - Pre-sign spend policy to enforce
 * @param ledger - Optional spend ledger for rolling caps, session caps, and circuit breaking
 * @param options - Optional evaluation overrides
 * @param options.nowMs - Optional timestamp override in milliseconds
 * @returns Allow decision with reservation ID, or structured deny decision with code and reason
 */
export function evaluateX402PreSignPolicy(
  input: { url: string; challenge: Record<string, unknown> },
  policy: X402SpendPolicy,
  ledger?: X402SpendLedger | null,
  options: { nowMs?: number } = {},
): X402PreSignDecision {
  const nowMs = options.nowMs ?? Date.now();

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(input.url);
  } catch {
    return {
      allow: false,
      code: "invalid_url",
      reason: `Invalid request URL "${input.url}".`,
      origin: null,
      challenge: null,
    };
  }

  const origin = parsedUrl.origin.toLowerCase();
  const isHttps = parsedUrl.protocol === "https:";
  const isHttp = parsedUrl.protocol === "http:";
  const allowLoopback = policy.allowLoopbackHttp ?? true;
  const allowInsecure = policy.allowInsecureHttp ?? false;

  if (
    !isHttps &&
    !(isHttp && (allowInsecure || (allowLoopback && isLoopbackHostname(parsedUrl.hostname))))
  ) {
    return {
      allow: false,
      code: "insecure_transport",
      reason: `Refusing x402 payment over insecure transport "${parsedUrl.protocol}" for origin "${origin}".`,
      origin,
      challenge: null,
    };
  }

  const rawChallenge = input.challenge ?? {};
  const scheme = String(rawChallenge.scheme ?? "").trim();
  const network = String(rawChallenge.network ?? "").trim();
  const asset = String(rawChallenge.asset ?? "").trim();
  const payTo = String(rawChallenge.payTo ?? rawChallenge.pay_to ?? "").trim();
  const amountAtomic = parseNonNegativeAtomic(
    rawChallenge.maxAmountRequired ?? rawChallenge.max_amount_required ?? rawChallenge.amount,
  );

  if (!scheme || !network || !asset || !payTo || amountAtomic === null) {
    return {
      allow: false,
      code: "invalid_challenge",
      reason:
        "Live 402 payment requirement is missing required scheme, network, asset, payTo, or atomic amount.",
      origin,
      challenge: null,
    };
  }

  const challenge: NormalizedX402Challenge = {
    scheme,
    network,
    asset,
    payTo,
    amountAtomic,
  };

  if (policy.allowedSchemes && policy.allowedSchemes.length > 0) {
    const allowed = policy.allowedSchemes.map(s => s.trim().toLowerCase());
    if (!allowed.includes(scheme.toLowerCase())) {
      return {
        allow: false,
        code: "disallowed_scheme",
        reason: `Scheme "${scheme}" is not in allowedSchemes (${policy.allowedSchemes.join(", ")}).`,
        origin,
        challenge,
      };
    }
  }

  if (policy.allowedNetworks && policy.allowedNetworks.length > 0) {
    const allowed = policy.allowedNetworks.map(n => n.trim().toLowerCase());
    if (!allowed.includes(network.toLowerCase())) {
      return {
        allow: false,
        code: "disallowed_network",
        reason: `Network "${network}" is not in allowedNetworks (${policy.allowedNetworks.join(", ")}).`,
        origin,
        challenge,
      };
    }
  }

  if (policy.allowedAssets && policy.allowedAssets.length > 0) {
    if (!policy.allowedAssets.some(a => addressesMatch(a, asset))) {
      return {
        allow: false,
        code: "disallowed_asset",
        reason: `Asset "${asset}" is not in allowedAssets.`,
        origin,
        challenge,
      };
    }
  }

  if (policy.allowedPayTo && policy.allowedPayTo.length > 0) {
    if (!policy.allowedPayTo.some(addr => addressesMatch(addr, payTo))) {
      return {
        allow: false,
        code: "untrusted_pay_to",
        reason: `Recipient payTo "${payTo}" is not in allowedPayTo.`,
        origin,
        challenge,
      };
    }
  }

  if (policy.pinnedPayToByOrigin) {
    for (const [configuredOrigin, pinnedValue] of Object.entries(policy.pinnedPayToByOrigin)) {
      const normalizedConfigured =
        normalizeOriginKey(configuredOrigin) ?? configuredOrigin.trim().toLowerCase();
      if (normalizedConfigured === origin) {
        const pinnedList = Array.isArray(pinnedValue) ? pinnedValue : [pinnedValue];
        if (!pinnedList.some(addr => addressesMatch(addr, payTo))) {
          return {
            allow: false,
            code: "pinned_pay_to_mismatch",
            reason: `Recipient payTo "${payTo}" does not match pinned recipient for origin "${origin}".`,
            origin,
            challenge,
          };
        }
        break;
      }
    }
  }

  if (policy.maxPerCallAtomic !== undefined) {
    const maxPerCall = parseNonNegativeAtomic(policy.maxPerCallAtomic);
    if (maxPerCall === null) {
      return {
        allow: false,
        code: "invalid_policy",
        reason: "spendPolicy.maxPerCallAtomic must be a non-negative integer.",
        origin,
        challenge,
      };
    }
    if (amountAtomic > maxPerCall) {
      return {
        allow: false,
        code: "max_per_call_exceeded",
        reason: `Payment amount (${amountAtomic.toString()}) exceeds maxPerCallAtomic (${maxPerCall.toString()}).`,
        origin,
        challenge,
      };
    }
  }

  if (ledger) {
    const cooldown = ledger.isOriginInCooldown(origin, nowMs);
    if (cooldown.inCooldown) {
      return {
        allow: false,
        code: "origin_circuit_open",
        reason: `Origin "${origin}" is in failure cooldown for ${cooldown.retryAfterMs}ms (${cooldown.lastFailureReason ?? "recent_failures"}).`,
        origin,
        challenge,
      };
    }

    if (policy.maxPerOriginWindowAtomic !== undefined) {
      const maxOriginWindow = parseNonNegativeAtomic(policy.maxPerOriginWindowAtomic);
      if (maxOriginWindow === null) {
        return {
          allow: false,
          code: "invalid_policy",
          reason: "spendPolicy.maxPerOriginWindowAtomic must be a non-negative integer.",
          origin,
          challenge,
        };
      }
      const windowMs = policy.windowMs ?? DEFAULT_WINDOW_MS;
      const usedInWindow = ledger.getOriginWindowSpend(origin, windowMs, nowMs);
      if (usedInWindow + amountAtomic > maxOriginWindow) {
        return {
          allow: false,
          code: "origin_window_cap_exceeded",
          reason: `Origin "${origin}" window spend (${(usedInWindow + amountAtomic).toString()}) exceeds maxPerOriginWindowAtomic (${maxOriginWindow.toString()}).`,
          origin,
          challenge,
        };
      }
    }

    if (policy.maxSessionAtomic !== undefined) {
      const maxSession = parseNonNegativeAtomic(policy.maxSessionAtomic);
      if (maxSession === null) {
        return {
          allow: false,
          code: "invalid_policy",
          reason: "spendPolicy.maxSessionAtomic must be a non-negative integer.",
          origin,
          challenge,
        };
      }
      const usedSession = ledger.getSessionSpend();
      if (usedSession + amountAtomic > maxSession) {
        return {
          allow: false,
          code: "session_cap_exceeded",
          reason: `Session spend (${(usedSession + amountAtomic).toString()}) exceeds maxSessionAtomic (${maxSession.toString()}).`,
          origin,
          challenge,
        };
      }
    }

    const reservationId = ledger.reserve({ origin, amountAtomic, nowMs });
    return {
      allow: true,
      reservationId,
      origin,
      challenge,
    };
  }

  return {
    allow: true,
    reservationId: null,
    origin,
    challenge,
  };
}
