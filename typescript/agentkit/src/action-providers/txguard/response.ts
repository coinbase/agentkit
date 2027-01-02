import { sanitizeOnchainMetadata } from "../../utils";

/** Maximum TxGuard response size in bytes. */
export const MAX_RESPONSE_BYTES = 128 * 1024;
const MAX_DEPTH = 6;
const MAX_ITEMS = 30;
const MAX_NODES = 600;

/** Approved top-level safety report fields. */
const REPORT_FIELDS = new Set(
  `
verdict findings reasonCodes reasons chain chainId simulatedAtBlock knownProtocol decodedCall
proxy incomplete missingData simulationFallback riskScore riskLevel recommendedAction
from to toIsContract gasUsed assetChanges nftChanges approvals sellBackTests reverted
eip7702Authorizations eip7702Delegation
address isContract bytecodeSize knownLabel hasSelfdestruct capabilities account forensic
forensics solBalance goplusSecurity
primaryType summary
ok policyPreset policyPassed policyViolations tx typedData token safety
name symbol decimals supply owner ownerRenounced paused
probeAmountNativeWei probeAmountLamports buy sell roundTrip directV2Check contractRisk
simulationUnavailable unverified fallback receivedTokens
mintAuthority freezeAuthority transferFeeAuthority transferFeeBps extensions
simulation usdTelemetry contractSecurity marketTelemetry marketSignals remediation
strictPolicyEscalated
`
    .trim()
    .split(/\s+/),
);

/** Approved fields inside structured safety details. */
const DETAIL_FIELDS = new Set(
  `
${[...REPORT_FIELDS].join(" ")}
category implementation detectedVia beacon admin beaconAddress delegate delegateAddress
function signature selector kind args summary innerCalls calls operation path
amount unlimited spender spenderIsContract spenderEip7702Delegate collection tokenId approved
change raw direction counterparty
result quotedOut simulatedOut hiddenSellLossPct quotedOutUsd simulatedOutUsd
simulatedOutWei simulatedOutQuoteUnits spentWei receivedBackWei quotedBackWei
spentQuoteUnits receivedBackQuoteUnits roundTripLossPct aggregatorRouteLossPct
spentLamports receivedBackLamports quotedOutLamports priceImpactPct
buyOk sellOk buyLossVsQuotePct sellLossVsQuotePct
knownIssuer codeUnavailable
domainName verifyingContract deadline expiry expiration validBefore validTo
recipient recipients sender receiver witnessRecipient itemCount items
operator delegatee authority newAuthority authorityType action
tokenMeta nativeBalanceWei txCount erc20 governance totalSupply
lamports executable programId
programs program instruction source destination mint sol
txVersion numSignatures staticInstructions addressTableLookups
solTransfers tokenTransfers tokenApprovals authorityChanges computeBudget unitsConsumed
unitLimit unitPrice success err
code severity level message triggeredBy requestedAmount
pricedAt nativeSymbol nativePriceUsd nativeValueUsd estimatedValueAtRiskUsd highValueAlert
breakdown nativeOutflowUsd tokenOutflowUsd approvalExposureUsd unlimitedApproval unpricedAssets
source isOpenSource isProxy isMintable hiddenOwner canTakeBackOwnership ownerChangeBalance
buyTaxPct sellTaxPct holderCount ownerAddress creatorAddress flags warnings malicious
phishing_activities stealing_attack honeypot_related_address cybercrime sanctioned blackmail
darkweb_transactions malicious_mining_activities fake_kyc mixer
priceUsd liquidityUsd volume24hUsd fdvUsd pairAddress pairAgeHours txns24h buys sells dexId
mintAuthority freezeAuthority extensionType type basisPoints transferFee
`
    .trim()
    .split(/\s+/),
);

const ENUMS: Record<string, readonly string[]> = {
  verdict: ["ALLOW", "WARN", "BLOCK"],
  riskLevel: ["LOW", "MEDIUM", "HIGH", "CRITICAL"],
  recommendedAction: ["PROCEED", "REVIEW_BEFORE_SIGNING", "REJECT_DO_NOT_SIGN"],
};

const BOOLEAN_FIELDS = new Set([
  "incomplete",
  "ok",
  "policyPassed",
  "isProxy",
  "isContract",
  "toIsContract",
  "spenderIsContract",
  "unlimited",
  "approved",
  "reverted",
  "simulationUnavailable",
]);

const CODE_FIELDS = new Set(["reasonCodes", "missingData", "code", "triggeredBy"]);
const REASON_FIELDS = new Set(["reasons", "reason"]);

/** Mutable budget shared by one filtered response. */
interface Budget {
  nodes: number;
  truncated: boolean;
}

/**
 * Determine whether a value is a JSON object.
 *
 * @param value - Value to inspect.
 * @returns True for non-null, non-array objects.
 */
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Copy approved safety data, sanitizing strings and limiting output size.
 *
 * @param value - Untrusted response value.
 * @param field - Approved field containing the value.
 * @param depth - Current nesting depth.
 * @param budget - Remaining output budget.
 * @returns The filtered value, or undefined if it is not allowed.
 */
function filterValue(value: unknown, field: string, depth: number, budget: Budget): unknown {
  if (depth > MAX_DEPTH || budget.nodes <= 0) {
    budget.truncated = true;
    return undefined;
  }
  budget.nodes--;
  if (CODE_FIELDS.has(field) && !Array.isArray(value) && typeof value !== "string") {
    return undefined;
  }
  if (value === null) return null;
  if (BOOLEAN_FIELDS.has(field) && typeof value !== "boolean") return undefined;
  if (Object.prototype.hasOwnProperty.call(ENUMS, field)) {
    return typeof value === "string" && ENUMS[field].includes(value) ? value : undefined;
  }
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") {
    const cap =
      field === "name" || field === "symbol" || field === "domainName"
        ? 50
        : REASON_FIELDS.has(field) || field === "summary" || field === "message"
          ? 200
          : 128;
    const clean = sanitizeOnchainMetadata(value.replace(/[\r\n\t]+/g, " "), cap);
    if (CODE_FIELDS.has(field) && !/^[A-Za-z0-9_.:-]+$/.test(clean) && clean !== "") {
      return undefined;
    }
    if (sanitizeOnchainMetadata(value.replace(/[\r\n\t]+/g, " "), value.length + 1).length > cap) {
      budget.truncated = true;
    }
    return clean;
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_ITEMS) budget.truncated = true;
    return value
      .slice(0, MAX_ITEMS)
      .map(item => filterValue(item, field, depth + 1, budget))
      .filter(item => item !== undefined);
  }
  if (isObject(value)) {
    const out: Record<string, unknown> = {};
    const allowed = depth === 0 ? REPORT_FIELDS : DETAIL_FIELDS;
    for (const key of allowed) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      const filtered = filterValue(value[key], key, depth + 1, budget);
      if (filtered !== undefined) out[key] = filtered;
    }
    return out;
  }
  return undefined;
}

/**
 * Return only approved, sanitized and bounded safety information for the agent.
 *
 * @param record - Untrusted TxGuard response.
 * @returns Filtered safety report.
 */
export function filterTxGuardResponse(record: Record<string, unknown>): Record<string, unknown> {
  const budget: Budget = { nodes: MAX_NODES, truncated: false };
  // Filter the root without consuming depth needed by nested reports.
  const out: Record<string, unknown> = {};
  for (const key of REPORT_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    const filtered = filterValue(record[key], key, 1, budget);
    if (filtered !== undefined) out[key] = filtered;
  }
  if (budget.truncated) out.detailsTruncated = true;
  return out;
}

/**
 * Read and parse a response without exceeding the byte limit.
 *
 * @param response - HTTP response.
 * @param controller - Controller used to abort oversized responses.
 * @returns The parsed JSON value.
 */
export async function readTxGuardResponse(
  response: Response,
  controller: AbortController,
): Promise<unknown> {
  const tooLarge = (): Error => {
    if (response.body) void response.body.cancel().catch(() => undefined);
    controller.abort();
    return new Error(`TxGuard response exceeds the ${MAX_RESPONSE_BYTES}-byte limit`);
  };
  const length = response.headers.get("content-length");
  if (length !== null && Number(length) > MAX_RESPONSE_BYTES) throw tooLarge();
  if (!response.body) throw new Error("TxGuard returned an invalid response");

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        controller.abort();
        throw new Error(`TxGuard response exceeds the ${MAX_RESPONSE_BYTES}-byte limit`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new Error("TxGuard returned an invalid JSON response");
  }
}
