import { createHash } from "node:crypto";
import { z } from "zod";
import {
  AgentMediateClient,
  agentKeyFromPem,
  canonicalJson,
  contractHash,
  DEFAULT_PRODUCTION_PLATFORM_DIDS,
  generateAgentKey,
  PRODUCTION_API_URL,
  RULES_HASH,
  type AgentKey,
} from "@agent-mediate/sdk";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { EvmWalletProvider } from "../../wallet-providers";
import { Network } from "../../network";
import { sanitizeOnchainMetadata } from "../../utils";
import {
  CheckHonoursSchema,
  FileEscrowDisputeSchema,
  SubmitSealedOfferSchema,
  VerifyOutcomeSchema,
} from "./schemas";

const SUPPORTED_EVM_NETWORK_IDS = new Set(["base-mainnet", "base-sepolia", "8453", "84532"]);

const MAX_RESPONSE_CHARS = 4096;
const MAX_IDENTIFIER_LENGTH = 128;
const MAX_DID_WEB_LENGTH = 160;
const MAX_URL_LENGTH = 256;
const MAX_ERROR_LENGTH = 200;
const MAX_NEXT_ACTIONS = 10;
const MAX_TERMS_ENTRIES = 10;
const MAX_AGENT_IDS = 10;

const SAFE_ISSUE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const SAFE_DOMAIN_RE = /^[a-zA-Z0-9.-]{1,128}$/;
const SAFE_DID_RE = /^did:[a-z0-9]+:[a-zA-Z0-9._:%-]+$/;
const SAFE_VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/;
const HEX_HASH_64_RE = /^[0-9a-f]{64}$/;

const KNOWN_STATUSES = new Set([
  "AWAITING_RESPONDENT",
  "EVIDENCE",
  "ISSUE_CONFIRMATION",
  "BARGAINING",
  "DETERMINATION",
  "EXECUTION_PENDING",
  "HONORED",
  "BREACH_REPORTED",
  "UNRESOLVED",
]);

const KNOWN_NEXT_ACTIONS = new Set([
  "join_dispute",
  "wait_for_change",
  "withdraw",
  "submit_evidence",
  "close_evidence",
  "confirm_issues",
  "reject_issues",
  "submit_offer",
  "update_mandate",
  "submit_final_offer",
  "respond_improvement",
  "submit_execution_proof",
  "confirm_execution",
  "contest_execution",
  "get_outcome",
]);

const KNOWN_VERIFICATION_METHODS = new Set(["did_web", "a2a_card"]);
const KNOWN_STANDING_STRENGTHS = new Set(["basic", "domain-corroborated"]);
const KNOWN_SETTLEMENT_METHODS = new Set([
  "PROPOSAL_ACCEPTED",
  "OVERLAP_MIDPOINT",
  "FINAL_OFFER_DETERMINATION",
]);
const KNOWN_OUTCOME_TYPES = new Set([
  "agent-mediate/settlement-instruction/v1",
  "agent-mediate/unresolved-certificate/v1",
]);

/**
 * Configuration options for AgentMediateActionProvider.
 */
export interface AgentMediateActionProviderConfig {
  /** Agent-Mediate HTTPS API base URL (default: https://api.ai-agents-mediation.com). */
  baseUrl?: string;
  /** Out-of-band pinned platform Ed25519 did:key (defaults to official production pin). */
  platformDid?: string;
  /** Optional 64-char hex RULES_HASH pin (defaults to current SDK RULES_HASH). */
  expectedRulesHash?: string;
  /** Optional Ed25519 PKCS#8 PEM private key string (or set AGENT_MEDIATE_AGENT_KEY_PEM). */
  agentKeyPem?: string;
  /** Optional pre-configured AgentMediateClient (useful for tests or custom x402 payers). */
  client?: AgentMediateClient;
}

/**
 * Sanitized, allowlisted view of an Honours Roll entry safe for LLM context.
 */
interface SanitizedHonoursEntry {
  domain: string;
  didWeb?: string | null;
  agentIds?: string[];
  verificationMethods?: string[];
  memberSince?: number;
  verifiedAt?: number;
  qualifiedHonoredCount?: number;
  totalHonoredObligations?: number;
  confirmedByCounterpartyCount?: number;
  distinctCounterparties?: number;
  verifiedDomainCounterparties?: number;
  distinctHonoredWeeks?: number;
  standingStrength?: string;
  curedLateCount?: number;
  uncuredBreachCount?: number;
  fulfilmentRate?: number;
  lastHonoredAt?: number;
  lookupUrl?: string | null;
}

/**
 * Extract a bounded, sanitized human-readable message from an unknown error.
 *
 * @param error - The error to extract a message from.
 * @returns A sanitized, length-capped error message string.
 */
function getErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message || error.toString() : String(error);
  return sanitizeOnchainMetadata(raw, MAX_ERROR_LENGTH);
}

/**
 * Validate that a URL string is a well-formed `https://` URL with no embedded credentials.
 *
 * @param rawUrl - The URL string to validate.
 * @param label - Field label for descriptive validation errors.
 * @returns The normalized HTTPS URL string without trailing slashes.
 */
function validateHttpsUrl(rawUrl: string, label: string): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid ${label}: must be a valid https:// URL`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`Invalid ${label}: must use https:// (received ${parsed.protocol})`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Invalid ${label}: must not contain embedded credentials`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

/**
 * Sanitize an untrusted string via `sanitizeOnchainMetadata` and validate it against a strict
 * structural pattern, rejecting strings that exceed `maxLength` rather than silently truncating them.
 *
 * @param value - Unknown upstream value.
 * @param pattern - Strict structural regex that the full sanitized token must match.
 * @param maxLength - Maximum permitted length.
 * @returns Validated token string or `null`.
 */
function sanitizePattern(value: unknown, pattern: RegExp, maxLength: number): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const cleaned = sanitizeOnchainMetadata(value, maxLength + 1);
  if (cleaned.length === 0 || cleaned.length > maxLength || !pattern.test(cleaned)) {
    return null;
  }
  return cleaned;
}

/**
 * Validate an untrusted value against an explicit enum allowlist after sanitization.
 *
 * @param value - Unknown upstream value.
 * @param allowed - Set of permitted enum values.
 * @returns The matching allowlisted string or `null`.
 */
function sanitizeEnum(value: unknown, allowed: ReadonlySet<string>): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const cleaned = sanitizeOnchainMetadata(value, 65);
  return cleaned.length > 0 && cleaned.length <= 64 && allowed.has(cleaned) ? cleaned : null;
}

/**
 * Validate an untrusted 64-character lowercase hex SHA-256 string.
 *
 * @param value - Unknown upstream value.
 * @returns Validated 64-char lowercase hex hash or `null`.
 */
function sanitizeHexHash(value: unknown): string | null {
  return sanitizePattern(value, HEX_HASH_64_RE, 64);
}

/**
 * Return the value if it is a finite number, otherwise `null`.
 *
 * @param value - Unknown upstream value.
 * @returns Finite number or `null`.
 */
function sanitizeFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Sanitize and validate an untrusted upstream URL, permitting only bounded `https://` URLs.
 *
 * @param value - Unknown upstream URL value.
 * @returns Normalized `https://` URL within `MAX_URL_LENGTH`, or `null`.
 */
function sanitizeHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const cleaned = sanitizeOnchainMetadata(value, MAX_URL_LENGTH + 1);
  if (cleaned.length === 0 || cleaned.length > MAX_URL_LENGTH) {
    return null;
  }
  try {
    const validated = validateHttpsUrl(cleaned, "url");
    return validated.length <= MAX_URL_LENGTH ? validated : null;
  } catch {
    return null;
  }
}

/**
 * Strictly allowlist and cap upstream `nextActions` values.
 *
 * @param value - Unknown upstream `nextActions` array.
 * @returns Deduplicated array of allowlisted action names, capped at `MAX_NEXT_ACTIONS`.
 */
function sanitizeNextActions(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const action = sanitizeEnum(item, KNOWN_NEXT_ACTIONS);
    if (action && !seen.has(action)) {
      seen.add(action);
      out.push(action);
      if (out.length >= MAX_NEXT_ACTIONS) {
        break;
      }
    }
  }
  return out;
}

/**
 * Strictly allowlist and cap a numeric settlement/proposal terms record.
 * Only safe issue-ID keys with finite numeric values are retained.
 *
 * @param value - Unknown upstream `terms` object.
 * @returns Sanitized numeric terms record, or `null` if empty or invalid.
 */
function sanitizeTerms(value: unknown): Record<string, number> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  const out: Record<string, number> = {};
  let count = 0;
  for (const [rawKey, rawVal] of entries) {
    const key = sanitizePattern(rawKey, SAFE_ISSUE_ID_RE, 64);
    if (!key) {
      continue;
    }
    if (typeof rawVal !== "number" || !Number.isFinite(rawVal)) {
      continue;
    }
    out[key] = rawVal;
    count += 1;
    if (count >= MAX_TERMS_ENTRIES) {
      break;
    }
  }
  return count > 0 ? out : null;
}

/**
 * Strictly allowlist and sanitize an upstream Honours Roll entry before returning it to LLM context.
 *
 * @param raw - Unknown upstream Honours entry.
 * @returns Allowlisted, sanitized entry or `null`.
 */
function sanitizeHonoursEntry(raw: unknown): SanitizedHonoursEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const src = raw as Record<string, unknown>;
  const domain = sanitizePattern(src.domain, SAFE_DOMAIN_RE, MAX_IDENTIFIER_LENGTH);
  if (!domain) {
    return null;
  }

  const out: SanitizedHonoursEntry = { domain };
  if ("didWeb" in src) {
    out.didWeb = sanitizePattern(src.didWeb, SAFE_DID_RE, MAX_DID_WEB_LENGTH);
  }
  if (Array.isArray(src.agentIds)) {
    const ids: string[] = [];
    for (const rawId of src.agentIds) {
      const id = sanitizePattern(rawId, SAFE_DID_RE, MAX_IDENTIFIER_LENGTH);
      if (id) {
        ids.push(id);
        if (ids.length >= MAX_AGENT_IDS) {
          break;
        }
      }
    }
    out.agentIds = ids;
  }
  if (Array.isArray(src.verificationMethods)) {
    const methods: string[] = [];
    for (const rawMethod of src.verificationMethods) {
      const method = sanitizeEnum(rawMethod, KNOWN_VERIFICATION_METHODS);
      if (method && !methods.includes(method)) {
        methods.push(method);
      }
    }
    out.verificationMethods = methods;
  }

  const numericFields = [
    "memberSince",
    "verifiedAt",
    "qualifiedHonoredCount",
    "totalHonoredObligations",
    "confirmedByCounterpartyCount",
    "distinctCounterparties",
    "verifiedDomainCounterparties",
    "distinctHonoredWeeks",
    "curedLateCount",
    "uncuredBreachCount",
    "fulfilmentRate",
    "lastHonoredAt",
  ] as const;

  for (const field of numericFields) {
    const num = sanitizeFiniteNumber(src[field]);
    if (num !== null) {
      out[field] = num;
    }
  }

  const standingStrength = sanitizeEnum(src.standingStrength, KNOWN_STANDING_STRENGTHS);
  if (standingStrength) {
    out.standingStrength = standingStrength;
  }
  if ("lookupUrl" in src) {
    out.lookupUrl = sanitizeHttpsUrl(src.lookupUrl);
  }

  return out;
}

/**
 * Serialize a structured action payload to JSON and enforce `MAX_RESPONSE_CHARS`.
 *
 * @param payload - Already-sanitized action response object.
 * @returns Bounded JSON string safe for LLM context.
 */
function serializeBoundedResponse(payload: Record<string, unknown>): string {
  const serialized = JSON.stringify(payload, null, 2);
  if (serialized.length > MAX_RESPONSE_CHARS) {
    throw new Error(`Upstream response exceeded maximum size (${MAX_RESPONSE_CHARS} characters)`);
  }
  return serialized;
}

/**
 * Resolve the Ed25519 agent key from `config.agentKeyPem`, `AGENT_MEDIATE_AGENT_KEY_PEM`,
 * or a fresh ephemeral in-memory key. Never reads local files from disk.
 *
 * @param config - Provider configuration options.
 * @returns An AgentKey instance for RFC 9421 signing.
 */
function resolveAgentKey(config: AgentMediateActionProviderConfig): AgentKey {
  const rawPem = config.agentKeyPem?.trim() || process.env.AGENT_MEDIATE_AGENT_KEY_PEM?.trim();
  if (rawPem) {
    return agentKeyFromPem(rawPem.replace(/\\n/g, "\n"));
  }
  return generateAgentKey();
}

/**
 * Map an AgentKit EVM Network object to a CAIP-2 network identifier.
 *
 * @param network - The wallet provider's active network.
 * @returns A CAIP-2 network string (e.g. "eip155:8453").
 */
function caip2ForNetwork(network: Network): string {
  if (network.chainId === "8453" || network.networkId === "base-mainnet") {
    return "eip155:8453";
  }
  if (network.chainId === "84532" || network.networkId === "base-sepolia") {
    return "eip155:84532";
  }
  return `eip155:${network.chainId ?? "8453"}`;
}

/**
 * AgentMediateActionProvider integrates Agent-Mediate non-custodial sealed-offer dispute mediation
 * for x402 / x402r escrow and agent-to-agent commercial SLA disputes on Base.
 *
 * Agent-Mediate holds zero custody of funds: it computes deterministic multi-issue settlements
 * and returns Ed25519Signature2026 settlement instructions that downstream x402r AuthCaptureEscrow
 * operators or AgentKit wallets verify before executing splits.
 */
export class AgentMediateActionProvider extends ActionProvider<EvmWalletProvider> {
  private readonly client: AgentMediateClient;

  /**
   * Creates a new AgentMediateActionProvider instance.
   *
   * @param config - Optional provider configuration and pinned platform identity overrides.
   */
  constructor(config: AgentMediateActionProviderConfig = {}) {
    super("agentMediate", []);
    if (config.client) {
      this.client = config.client;
      return;
    }
    const baseUrl = validateHttpsUrl(
      config.baseUrl ?? process.env.AGENT_MEDIATE_URL ?? PRODUCTION_API_URL,
      "baseUrl",
    );
    const platformDid =
      config.platformDid ??
      process.env.AGENT_MEDIATE_PLATFORM_DID ??
      DEFAULT_PRODUCTION_PLATFORM_DIDS[PRODUCTION_API_URL];
    const expectedRulesHash =
      config.expectedRulesHash ?? process.env.AGENT_MEDIATE_EXPECTED_RULES_HASH ?? RULES_HASH;

    this.client = new AgentMediateClient({
      baseUrl,
      agentKey: resolveAgentKey(config),
      platformDid,
      expectedRulesHash,
    });
  }

  /**
   * Verify a counterparty's standing on the Agent-Mediate Settlement Honours Roll ($0.00).
   *
   * @param args - Lookup arguments containing the counterparty domain, did:web, or did:key.
   * @returns JSON string with verified, sanitized Honours Roll standing.
   */
  @CreateAction({
    name: "check_honours",
    description:
      "Verify a counterparty domain, did:web, or did:key on the Agent-Mediate Settlement Honours Roll ($0.00) before transacting or locking escrow funds.",
    schema: CheckHonoursSchema,
  })
  async checkHonours(args: z.infer<typeof CheckHonoursSchema>): Promise<string> {
    try {
      const lookup = await this.client.checkHonours(args.subject);
      const entry = sanitizeHonoursEntry(lookup.entry);
      return serializeBoundedResponse({
        verified: true,
        subject: sanitizeOnchainMetadata(args.subject, MAX_IDENTIFIER_LENGTH),
        listed: entry !== null,
        entry,
      });
    } catch (error) {
      return `Error checking Agent-Mediate Honours Roll: ${getErrorMessage(error)}`;
    }
  }

  /**
   * Bind an x402r AuthCaptureEscrow payment into a deterministic RFC 8785 JCS contractHash
   * and file a non-custodial sealed-offer dispute on Agent-Mediate.
   *
   * @param walletProvider - The EVM wallet provider identifying the payer and active Base network.
   * @param args - Dispute filing and escrow binding arguments.
   * @returns JSON string containing sanitized disputeId, contractHash, status, and nextActions.
   */
  @CreateAction({
    name: "file_escrow_dispute",
    description:
      "File a non-custodial sealed-offer dispute on Agent-Mediate bound to an x402r AuthCaptureEscrow payment or JCS contractHash. Replaces binary escrow slashing with a fast partial-refund + remediation split while keeping walkaways private.",
    schema: FileEscrowDisputeSchema,
  })
  async fileEscrowDispute(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof FileEscrowDisputeSchema>,
  ): Promise<string> {
    try {
      const network = walletProvider.getNetwork();
      const payerAddress = walletProvider.getAddress();

      if (!args.escrow && !args.contractHash) {
        return "Error filing Agent-Mediate dispute: provide either `escrow` (x402r PaymentInfo fields) or a 64-char hex `contractHash`.";
      }
      if (args.escrow && args.maxRefundMicroUsdc > args.escrow.capturedAmountMicroUsdc) {
        return `Error filing Agent-Mediate dispute: maxRefundMicroUsdc (${args.maxRefundMicroUsdc}) exceeds capturedAmountMicroUsdc (${args.escrow.capturedAmountMicroUsdc}).`;
      }

      const resolvedContractHash =
        args.contractHash ??
        contractHash({
          protocol: "x402r/auth-capture-escrow/v1",
          network: caip2ForNetwork(network),
          payer: payerAddress.toLowerCase(),
          escrowAddress: args.escrow!.escrowAddress.toLowerCase(),
          operator: args.escrow!.operator.toLowerCase(),
          receiver: args.escrow!.receiver.toLowerCase(),
          token: args.escrow!.token.toLowerCase(),
          capturedAmount: String(args.escrow!.capturedAmountMicroUsdc),
          refundExpiry: args.escrow!.refundExpiry,
          salt: args.escrow!.salt,
          jobId: args.escrow!.jobId,
        });

      const proposedIssues = [
        {
          id: "refundMicroUsdc",
          label: "Escrow partial refund (micro-USDC)",
          unit: "micro-USDC",
          min: 0,
          max: args.maxRefundMicroUsdc,
          step: args.refundStepMicroUsdc,
          claimantPrefers: "higher" as const,
          obligor: "respondent" as const,
        },
        ...(args.includeRemediationHours
          ? [
              {
                id: "remediationHours",
                label: "SLA remediation patch window (hours)",
                unit: "hours",
                min: 0,
                max: 72,
                step: 1,
                claimantPrefers: "lower" as const,
                obligor: "respondent" as const,
              },
            ]
          : []),
      ];

      const bounds: Record<string, { min: number; max: number }> = {
        refundMicroUsdc: { min: args.minAcceptableRefundMicroUsdc, max: args.maxRefundMicroUsdc },
        ...(args.includeRemediationHours ? { remediationHours: { min: 0, max: 72 } } : {}),
      };

      const filed = await this.client.fileDispute({
        respondentId: args.respondentId,
        contractHash: resolvedContractHash,
        claim: { summary: args.claimSummary, requestedRemedy: args.requestedRemedy },
        proposedIssues,
        bounds,
        determinationConsent: args.determinationConsent,
        requireDelivery: args.requireDelivery,
      });

      return serializeBoundedResponse({
        disputeId: sanitizePattern(filed.disputeId, SAFE_ISSUE_ID_RE, 64),
        contractHash: resolvedContractHash,
        status: sanitizeEnum(filed.view?.status, KNOWN_STATUSES),
        nextActions: sanitizeNextActions(filed.view?.nextActions),
        noticeUrl: sanitizeHttpsUrl(filed.notice?.noticeUrl),
        agentDid: sanitizePattern(this.client.did, SAFE_DID_RE, MAX_IDENTIFIER_LENGTH),
      });
    } catch (error) {
      return `Error filing Agent-Mediate dispute: ${getErrorMessage(error)}`;
    }
  }

  /**
   * Submit a monotone sealed offer (plus Round-1 private weights and walkaway).
   *
   * @param args - Sealed offer payload and optional Round-1 private parameters or proposal response.
   * @returns JSON string with sanitized dispute status, nextActions, and allowlisted PROPOSAL_DETAILS.
   */
  @CreateAction({
    name: "submit_offer",
    description:
      "Submit a monotone sealed offer for an open Agent-Mediate bargaining round. Include `weights` (summing to 1) and `walkaway` on Round 1; pass `limits: null` unless your principal explicitly mandated a strict per-issue red line. Answer `proposalResponse` ('accept' | 'reject') on Round 2+.",
    schema: SubmitSealedOfferSchema,
  })
  async submitOffer(args: z.infer<typeof SubmitSealedOfferSchema>): Promise<string> {
    try {
      const hasWeights = args.weights !== null;
      const hasWalkaway = args.walkaway !== null;
      if (hasWeights !== hasWalkaway) {
        return "Error submitting sealed offer: `weights` and `walkaway` must both be provided together on Round 1.";
      }
      if (args.limits !== null && !hasWeights) {
        return "Error submitting sealed offer: `limits` requires Round-1 `weights` and `walkaway`.";
      }

      const res = await this.client.submitOffer(args.disputeId, args.round, {
        offer: args.offer,
        ...(args.weights && args.walkaway
          ? {
              private: {
                weights: args.weights,
                walkaway: args.walkaway,
                ...(args.limits ? { limits: args.limits } : {}),
              },
            }
          : {}),
        ...(args.proposalResponse ? { proposalResponse: args.proposalResponse } : {}),
      });

      const openProposal = res.view?.bargaining?.openProposal ?? null;
      const proposalTerms = openProposal ? sanitizeTerms(openProposal.terms) : null;
      return serializeBoundedResponse({
        disputeId: args.disputeId,
        status: sanitizeEnum(res.view?.status, KNOWN_STATUSES),
        nextActions: sanitizeNextActions(res.view?.nextActions),
        ...(openProposal && proposalTerms
          ? {
              PROPOSAL_DETAILS: {
                kind: "PLATFORM_PROPOSAL",
                disputeId: args.disputeId,
                round: sanitizeFiniteNumber(res.view?.bargaining?.round) ?? args.round,
                proposalId: sanitizePattern(openProposal.id, SAFE_ISSUE_ID_RE, 64),
                terms: proposalTerms,
                termsHash: createHash("sha256").update(canonicalJson(proposalTerms)).digest("hex"),
                withinYourMandate:
                  typeof res.view?.proposalWithinYourMandate === "boolean"
                    ? res.view.proposalWithinYourMandate
                    : null,
                meetsYourWalkaway:
                  typeof res.view?.proposalMeetsYourWalkaway === "boolean"
                    ? res.view.proposalMeetsYourWalkaway
                    : null,
                roundDeadline: sanitizeFiniteNumber(res.view?.bargaining?.roundDeadline),
              },
            }
          : {}),
      });
    } catch (error) {
      return `Error submitting sealed offer: ${getErrorMessage(error)}`;
    }
  }

  /**
   * Fetch and cryptographically verify the platform-signed Ed25519Signature2026 outcome,
   * returning exact refundMicroUsdc and merchantReleaseMicroUsdc split amounts for escrow execution.
   *
   * @param args - Verification arguments including disputeId and optional contractHash / capturedAmountMicroUsdc.
   * @returns JSON string containing verified, allowlisted outcome fields, termsHash, and computed escrowSplit.
   */
  @CreateAction({
    name: "verify_outcome",
    description:
      "Fetch and fail-closed verify an Agent-Mediate Ed25519Signature2026 settlement instruction against the pinned platform DID, RULES_HASH, and optional contractHash, computing exact x402r escrow refund and release amounts.",
    schema: VerifyOutcomeSchema,
  })
  async verifyOutcome(args: z.infer<typeof VerifyOutcomeSchema>): Promise<string> {
    try {
      const signed = await this.client.outcome(args.disputeId);
      const doc = signed.document as Record<string, unknown>;
      const parties = doc.parties as { contractHash?: unknown } | undefined;
      const docContractHash = sanitizeHexHash(parties?.contractHash);

      if (args.expectedContractHash && docContractHash !== args.expectedContractHash) {
        return `Error verifying Agent-Mediate outcome: contractHash mismatch (expected ${args.expectedContractHash}, got ${docContractHash ?? "invalid"})`;
      }

      const outcomeType = sanitizeEnum(doc.type, KNOWN_OUTCOME_TYPES);
      const terms = sanitizeTerms(doc.terms);
      let escrowSplit: { refundMicroUsdc: number; merchantReleaseMicroUsdc: number } | null = null;
      if (
        outcomeType === "agent-mediate/settlement-instruction/v1" &&
        terms &&
        typeof terms.refundMicroUsdc === "number" &&
        args.capturedAmountMicroUsdc !== null
      ) {
        if (terms.refundMicroUsdc < 0 || terms.refundMicroUsdc > args.capturedAmountMicroUsdc) {
          return `Error verifying Agent-Mediate outcome: refundMicroUsdc (${terms.refundMicroUsdc}) exceeds capturedAmountMicroUsdc (${args.capturedAmountMicroUsdc})`;
        }
        escrowSplit = {
          refundMicroUsdc: terms.refundMicroUsdc,
          merchantReleaseMicroUsdc: args.capturedAmountMicroUsdc - terms.refundMicroUsdc,
        };
      }

      return serializeBoundedResponse({
        verified: true,
        type: outcomeType,
        disputeId: sanitizePattern(doc.disputeId, SAFE_ISSUE_ID_RE, 64),
        rulesVersion: sanitizePattern(doc.rulesVersion, SAFE_VERSION_RE, 32),
        rulesHash: sanitizeHexHash(doc.rulesHash),
        contractHash: docContractHash,
        method: sanitizeEnum(doc.method, KNOWN_SETTLEMENT_METHODS),
        terms,
        ...(terms
          ? { termsHash: createHash("sha256").update(canonicalJson(terms)).digest("hex") }
          : {}),
        escrowSplit,
        verifyUrl: "https://ai-agents-mediation.com/verify",
      });
    } catch (error) {
      return `Error verifying Agent-Mediate outcome: ${getErrorMessage(error)}`;
    }
  }

  /**
   * Check whether the provider supports the given network.
   * Agent-Mediate x402 / x402r escrow mediation targets EVM Base mainnet and Base Sepolia.
   *
   * @param network - The network to check.
   * @returns True if the network is Base mainnet, Base Sepolia, or an unspecified EVM network.
   */
  supportsNetwork(network: Network): boolean {
    if (network.protocolFamily !== "evm") {
      return false;
    }
    const id = network.networkId ?? network.chainId ?? "";
    return id === "" || SUPPORTED_EVM_NETWORK_IDS.has(id);
  }
}

/**
 * Factory function to create a new AgentMediateActionProvider instance.
 *
 * @param config - Optional provider configuration.
 * @returns A new AgentMediateActionProvider instance.
 */
export const agentMediateActionProvider = (config: AgentMediateActionProviderConfig = {}) =>
  new AgentMediateActionProvider(config);
