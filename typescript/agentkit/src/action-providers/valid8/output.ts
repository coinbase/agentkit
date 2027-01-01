import { VALID8_MAX_ARRAY_ITEMS, VALID8_MAX_SIGNATURE_ENTRIES } from "./constants";
import {
  asAssetValue,
  asCaip2,
  asCode,
  asDecimal,
  asDecisionId,
  asEnum,
  asFiniteNumber,
  asHash,
  asHash0x,
  asHost,
  asId,
  asLabel,
  asNonNegativeInteger,
  asNonNegativeNumber,
  asPositiveInteger,
  asSha256,
  asTimestamp,
  asUrl,
  decodeBase64UrlStrict,
  isPlainRecord,
  nullableField,
  own,
} from "./fields";
import {
  QUORUM_VERSION,
  canonicalizeArtifact,
  isArtifactOutputSafe,
  validateLiabilityArtifactShape,
} from "./artifact";

type Output = Record<string, unknown>;

const put = (target: Output, key: string, value: unknown): void => {
  if (value !== undefined) {
    target[key] = value;
  }
};

const mapArray = <T>(value: unknown, mapper: (item: unknown) => T | undefined): T[] | undefined => {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const result: T[] = [];
  for (const item of value) {
    if (result.length >= VALID8_MAX_ARRAY_ITEMS) {
      break;
    }
    const mapped = mapper(item);
    if (mapped !== undefined) {
      result.push(mapped);
    }
  }
  return result;
};

const PAYTO_CHECK_NAMES = [
  "payto_spendable",
  "payto_keeps_payment",
  "payto_network_matches_payment",
  "payto_record_matches_file",
] as const;

const PAYTO_OUTCOMES = ["passed", "failed", "unchecked"] as const;

const mapReputationEvidence = (value: unknown): Output | undefined => {
  if (!isPlainRecord(value)) {
    return undefined;
  }
  const result: Output = {};
  put(result, "status", asEnum(own(value, "status"), ["verified", "unverified"] as const));
  put(result, "source", asId(own(value, "source")));
  put(result, "observedAt", nullableField(own(value, "observedAt"), asTimestamp));
  const facts = own(value, "facts");
  if (isPlainRecord(facts)) {
    const mappedFacts: Output = {};
    put(mappedFacts, "agentId", asId(own(facts, "agentId")));
    const registered = own(facts, "registered");
    put(mappedFacts, "registered", typeof registered === "boolean" ? registered : undefined);
    put(mappedFacts, "feedbackCount", asFiniteNumber(own(facts, "feedbackCount")));
    put(mappedFacts, "clientsCount", asFiniteNumber(own(facts, "clientsCount")));
    if (Object.keys(mappedFacts).length > 0) {
      result.facts = mappedFacts;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
};

const mapNonDeliveryEvidence = (value: unknown): Output | undefined => {
  if (!isPlainRecord(value)) {
    return undefined;
  }
  const result: Output = {};
  put(result, "status", asCode(own(value, "status")));
  put(result, "source", asId(own(value, "source")));
  put(result, "observedAt", nullableField(own(value, "observedAt"), asTimestamp));
  put(result, "count", asFiniteNumber(own(value, "count")));
  put(result, "latestAt", nullableField(own(value, "latestAt"), asTimestamp));
  const facts = own(value, "facts");
  if (isPlainRecord(facts)) {
    const mappedFacts: Output = {};
    put(mappedFacts, "count", asFiniteNumber(own(facts, "count")));
    put(mappedFacts, "latestAt", nullableField(own(facts, "latestAt"), asTimestamp));
    if (Object.keys(mappedFacts).length > 0) {
      result.facts = mappedFacts;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
};

const mapPrecheckChecks = (value: unknown): Output | undefined => {
  if (!isPlainRecord(value)) {
    return undefined;
  }
  const result: Output = {};
  const boolKeys = [
    "endpointReachable",
    "tlsValid",
    "schemaValid",
    "recipientConsistent",
    "networkConsistent",
    "serviceIdentityConsistent",
    "paytoSpendable",
    "paytoKeepsPayment",
    "paytoNetworkMatchesPayment",
    "paytoRecordMatchesFile",
  ];
  const asNullableBoolean = (input: unknown): boolean | null | undefined => {
    if (input === null) {
      return null;
    }
    return typeof input === "boolean" ? input : undefined;
  };
  for (const key of boolKeys) {
    put(result, key, asNullableBoolean(own(value, key)));
  }
  put(
    result,
    "recipientAccountType",
    asEnum(own(value, "recipientAccountType"), ["contract", "eoa", "unverified"] as const),
  );
  put(result, "blacklistStatus", asEnum(own(value, "blacklistStatus"), ["unverified"] as const));
  put(
    result,
    "recentVerificationEvidence",
    asEnum(own(value, "recentVerificationEvidence"), ["unverified"] as const),
  );
  return Object.keys(result).length > 0 ? result : undefined;
};

const mapPayToChecks = (value: unknown): Output | undefined => {
  if (!isPlainRecord(value)) {
    return undefined;
  }
  const result: Output = {};
  put(
    result,
    "checks",
    mapArray(own(value, "checks"), item => asEnum(item, PAYTO_CHECK_NAMES)),
  );
  const rawOutcomes = own(value, "outcomes");
  if (isPlainRecord(rawOutcomes)) {
    const outcomes: Output = {};
    for (const name of PAYTO_CHECK_NAMES) {
      put(outcomes, name, asEnum(own(rawOutcomes, name), PAYTO_OUTCOMES));
    }
    if (Object.keys(outcomes).length > 0) {
      result.outcomes = outcomes;
    }
  }
  put(result, "reasonCodes", mapArray(own(value, "reasonCodes"), asId));
  return Object.keys(result).length > 0 ? result : undefined;
};

/**
 * Maps a precheck counterparty response to allowlisted fields
 *
 * @param raw - The untrusted response body
 * @returns The mapped result, or undefined when the decision is missing or invalid
 */
export const mapPrecheckCounterparty = (raw: unknown): Output | undefined => {
  if (!isPlainRecord(raw)) {
    return undefined;
  }
  const decision = asEnum(own(raw, "decision"), ["allow", "warn", "block", "unknown"] as const);
  if (decision === undefined) {
    return undefined;
  }
  const result: Output = { decision };
  put(result, "reasonCodes", mapArray(own(raw, "reasonCodes"), asId));
  put(result, "subjectHash", asHash0x(own(raw, "subjectHash")));
  const chainId = own(raw, "chainId");
  put(result, "chainId", chainId === 8453 ? 8453 : undefined);
  put(result, "evidenceAgeSeconds", asNonNegativeNumber(own(raw, "evidenceAgeSeconds")));
  put(result, "evidenceObservedAt", nullableField(own(raw, "evidenceObservedAt"), asTimestamp));
  put(result, "path", asEnum(own(raw, "path"), ["fast", "deep"] as const));
  const networkField = (input: unknown): string | undefined => {
    if (input === "global") {
      return "global";
    }
    return asCaip2(input);
  };
  put(result, "subjectNetwork", networkField(own(raw, "subjectNetwork")));
  put(result, "contractNetwork", networkField(own(raw, "contractNetwork")));
  const paymentNetwork = asCaip2(own(raw, "paymentNetwork"));
  put(result, "paymentNetwork", paymentNetwork === "eip155:8453" ? paymentNetwork : undefined);
  put(result, "evidenceRoot", asHash0x(own(raw, "evidenceRoot")));
  put(result, "checks", mapPrecheckChecks(own(raw, "checks")));
  put(result, "reputationEvidence", mapReputationEvidence(own(raw, "reputationEvidence")));
  put(result, "nonDeliveryEvidence", mapNonDeliveryEvidence(own(raw, "nonDeliveryEvidence")));
  put(result, "payToChecks", mapPayToChecks(own(raw, "payToChecks")));
  return result;
};

/**
 * Maps a local verification summary to fixed fields
 *
 * @param value - The local verification object
 * @returns The mapped summary, or undefined
 */
export const mapVerificationSummary = (value: unknown): Output | undefined => {
  if (!isPlainRecord(value)) {
    return undefined;
  }
  const result: Output = {};
  for (const key of ["valid", "signatureValid", "signerRecognized", "expired"] as const) {
    const entry = own(value, key);
    if (typeof entry === "boolean") {
      result[key] = entry;
    }
  }
  put(result, "decision", asEnum(own(value, "decision"), ["ALLOW", "HOLD", "DENY"] as const));
  const intent = own(value, "intent");
  if (isPlainRecord(intent)) {
    const mappedIntent: Output = {};
    put(mappedIntent, "asset", asAssetValue(own(intent, "asset")));
    put(mappedIntent, "maxAmount", asDecimal(own(intent, "maxAmount")));
    put(mappedIntent, "network", asCaip2(own(intent, "network")));
    put(mappedIntent, "payTo", asAssetValue(own(intent, "payTo")));
    put(mappedIntent, "resource", asUrl(own(intent, "resource"), true));
    if (Object.keys(mappedIntent).length === 5) {
      result.intent = mappedIntent;
    }
  }
  put(result, "evidenceDigest", asSha256(own(value, "evidenceDigest")));
  put(result, "keyId", asId(own(value, "keyId")));
  put(result, "error", asCode(own(value, "error")));
  return result;
};

/**
 * Maps a key document document error or unexpected response
 *
 * @param raw - The untrusted document
 * @returns The mapped error part, or undefined
 */
const mapKeyDocumentError = (raw: unknown): Output | undefined => {
  if (!isPlainRecord(raw)) {
    return undefined;
  }
  if (own(raw, "status") === "error" && own(raw, "error") === "unexpected_response") {
    return {
      status: "error",
      error: "unexpected_response",
      httpStatus: 200,
      message: "Valid8 returned an unexpected response.",
    };
  }
  return undefined;
};

export interface AuthorizeProofExtras {
  liabilityPresent: boolean;
  liabilityArtifact: Output | null;
  liabilityVerification: Output | null;
  onchainPassPresent: boolean;
  onchainPass: Output | null;
  onchainPassVerification: Output | null;
}

/**
 * Maps an authorize intent response to allowlisted fields
 *
 * @param raw - The untrusted response body
 * @param proofs - The locally verified proof objects
 * @returns The mapped result, or undefined when the body is malformed
 */
export const mapAuthorizeIntent = (
  raw: unknown,
  proofs: AuthorizeProofExtras,
): Output | undefined => {
  if (!isPlainRecord(raw)) {
    return undefined;
  }
  const result: Output = {};
  const ok = own(raw, "ok");
  put(result, "ok", typeof ok === "boolean" ? ok : undefined);
  put(result, "receiptSchemaVersion", asCode(own(raw, "receiptSchemaVersion")));
  put(result, "receiptHash", asHash(own(raw, "receiptHash")));
  put(
    result,
    "bindingMode",
    asEnum(own(raw, "bindingMode"), [
      "receipt_first_eip3009_nonce",
      "nonce_first_fallback",
    ] as const),
  );
  put(
    result,
    "recommendedEip3009Nonce",
    nullableField(own(raw, "recommendedEip3009Nonce"), asHash),
  );
  put(result, "x402PolicyVersion", asSha256(own(raw, "x402PolicyVersion")));
  if (proofs.liabilityPresent) {
    result.liabilityArtifact = proofs.liabilityArtifact;
    put(result, "liabilityVerification", proofs.liabilityVerification);
  }
  if (proofs.onchainPassPresent) {
    result.onchainPass = proofs.onchainPass;
    put(result, "onchainPassVerification", proofs.onchainPassVerification);
  }
  put(result, "asset", asAssetValue(own(raw, "asset")));
  put(result, "chainId", asPositiveInteger(own(raw, "chainId")));
  put(result, "network", asCaip2(own(raw, "network")));
  put(result, "paidAmount", asDecimal(own(raw, "paidAmount")));
  put(result, "paidAsset", asAssetValue(own(raw, "paidAsset")));
  const zeroFee = own(raw, "zeroFee");
  put(result, "zeroFee", typeof zeroFee === "boolean" ? zeroFee : undefined);
  put(result, "requestId", asId(own(raw, "requestId")));
  const idempotentReplay = own(raw, "idempotentReplay");
  put(
    result,
    "idempotentReplay",
    typeof idempotentReplay === "boolean" ? idempotentReplay : undefined,
  );

  const standing = own(raw, "standing");
  if (isPlainRecord(standing)) {
    const mapped: Output = {};
    put(mapped, "status", asEnum(own(standing, "status"), ["allow", "deny", "review"] as const));
    put(mapped, "ofacStatus", asCode(own(standing, "ofacStatus")));
    put(mapped, "ofacDatasetHash", asHash(own(standing, "ofacDatasetHash")));
    const contractCheck = own(standing, "contractCheck");
    if (isPlainRecord(contractCheck)) {
      const mappedCheck: Output = {};
      put(mappedCheck, "status", asCode(own(contractCheck, "status")));
      if (Object.keys(mappedCheck).length > 0) {
        mapped.contractCheck = mappedCheck;
      }
    }
    if (Object.keys(mapped).length > 0) {
      result.standing = mapped;
    }
  }

  const intentBinding = own(raw, "intentBinding");
  if (isPlainRecord(intentBinding)) {
    const mapped: Output = {};
    put(
      mapped,
      "status",
      asEnum(own(intentBinding, "status"), ["matched", "mismatched", "unverified"] as const),
    );
    put(mapped, "expectedHost", asHost(own(intentBinding, "expectedHost")));
    put(mapped, "actualHost", asHost(own(intentBinding, "actualHost")));
    const homographCheck = own(intentBinding, "homographCheck");
    if (isPlainRecord(homographCheck)) {
      const mappedHomograph: Output = {};
      const homographOk = own(homographCheck, "ok");
      put(mappedHomograph, "ok", typeof homographOk === "boolean" ? homographOk : undefined);
      const lookalike = nullableField(
        own(homographCheck, "lookalike"),
        input => asHost(input) ?? asId(input),
      );
      put(mappedHomograph, "lookalike", lookalike);
      if (Object.keys(mappedHomograph).length > 0) {
        mapped.homographCheck = mappedHomograph;
      }
    }
    if (Object.keys(mapped).length > 0) {
      result.intentBinding = mapped;
    }
  }

  const deliveryEvidence = own(raw, "deliveryEvidence");
  if (isPlainRecord(deliveryEvidence)) {
    const mapped: Output = {};
    put(mapped, "status", asCode(own(deliveryEvidence, "status")));
    const reportEndpoint = own(deliveryEvidence, "reportEndpoint");
    put(
      mapped,
      "reportEndpoint",
      reportEndpoint === "/api/x402/delivery/report" ? reportEndpoint : undefined,
    );
    if (Object.keys(mapped).length > 0) {
      result.deliveryEvidence = mapped;
    }
  }

  const screening = own(raw, "screening");
  if (isPlainRecord(screening)) {
    const mapped: Output = {};
    put(mapped, "status", asCode(own(screening, "status")));
    put(mapped, "screenedAt", nullableField(own(screening, "screenedAt"), asTimestamp));
    put(mapped, "datasetUpdatedAt", nullableField(own(screening, "datasetUpdatedAt"), asTimestamp));
    put(mapped, "maxAgeSeconds", asNonNegativeNumber(own(screening, "maxAgeSeconds")));
    const stale = own(screening, "stale");
    put(mapped, "stale", typeof stale === "boolean" ? stale : undefined);
    if (Object.keys(mapped).length > 0) {
      result.screening = mapped;
    }
  }

  const authorization = own(raw, "authorization");
  if (isPlainRecord(authorization)) {
    const mapped: Output = {};
    put(mapped, "category", asEnum(own(authorization, "category"), ["authorization"] as const));
    put(
      mapped,
      "code",
      asEnum(own(authorization, "code"), [
        "CLEARANCE_ALLOWED",
        "CLEARANCE_HOLD",
        "CLEARANCE_BLOCKED",
        "POLICY_DENIED",
      ] as const),
    );
    put(
      mapped,
      "decision",
      asEnum(own(authorization, "decision"), ["allow", "deny", "review"] as const),
    );
    put(mapped, "policyVersion", asSha256(own(authorization, "policyVersion")));
    put(mapped, "reasons", mapArray(own(authorization, "reasons"), asId));
    if (Object.keys(mapped).length > 0) {
      result.authorization = mapped;
    }
  }

  const bundleUrl = asUrl(own(raw, "bundleUrl"), true);
  const quorumPrefix = "https://quicksilveralgo.com/api/network/quorum/";
  if (bundleUrl !== undefined && bundleUrl.startsWith(quorumPrefix)) {
    const suffix = bundleUrl.slice(quorumPrefix.length);
    if (suffix.length > 0 && asDecisionId(suffix) === suffix) {
      result.bundleUrl = bundleUrl;
    }
  }
  put(result, "threshold", asPositiveInteger(own(raw, "threshold")));
  put(result, "signaturesCount", asNonNegativeInteger(own(raw, "signaturesCount")));

  return Object.keys(result).length > 0 ? result : undefined;
};

/**
 * Maps a witness directory response to allowlisted fields
 *
 * @param raw - The untrusted response body
 * @returns The mapped directory, or undefined when the body is malformed
 */
export const mapListWitnesses = (raw: unknown): Output | undefined => {
  if (!isPlainRecord(raw)) {
    return undefined;
  }
  const mapWitness = (item: unknown): Output | undefined => {
    if (!isPlainRecord(item)) {
      return undefined;
    }
    const witnessId = asId(own(item, "witnessId"));
    if (witnessId === undefined) {
      return undefined;
    }
    const witness: Output = { witnessId };
    put(witness, "kid", asId(own(item, "kid")));
    const publicKey = own(item, "publicKeyBase64Url");
    put(
      witness,
      "publicKeyBase64Url",
      decodeBase64UrlStrict(publicKey, 43, 32) !== null ? (publicKey as string) : undefined,
    );
    put(witness, "algorithm", asEnum(own(item, "algorithm"), ["Ed25519"] as const));
    put(witness, "status", asCode(own(item, "status")));
    put(witness, "registeredAt", nullableField(own(item, "registeredAt"), asTimestamp));
    put(witness, "lastVerifiedAt", nullableField(own(item, "lastVerifiedAt"), asTimestamp));
    put(witness, "lastHeartbeatAt", nullableField(own(item, "lastHeartbeatAt"), asTimestamp));
    put(witness, "label", asLabel(own(item, "label")));
    put(witness, "role", asCode(own(item, "role")));
    return witness;
  };

  const result: Output = {};
  put(result, "version", asEnum(own(raw, "version"), [QUORUM_VERSION] as const));
  put(result, "threshold", asPositiveInteger(own(raw, "threshold")));
  put(result, "activeCount", asNonNegativeInteger(own(raw, "activeCount")));
  put(result, "voting", asEnum(own(raw, "voting"), ["equal_one_witness_one_vote"] as const));
  const witnesses = mapArray(own(raw, "witnesses"), mapWitness);
  put(result, "witnesses", witnesses);
  return Object.keys(result).length > 0 ? result : undefined;
};

/**
 * Maps a quorum bundle response with strict whole-object checks
 *
 * @param raw - The untrusted response body
 * @param requestedDecisionId - The decision id the caller asked for
 * @returns The mapped bundle or a local error code
 */
export const mapQuorumBundle = (
  raw: unknown,
  requestedDecisionId: string,
): { bundle?: Output; error?: string } => {
  if (!isPlainRecord(raw)) {
    return { error: "unexpected_response" };
  }
  if (own(raw, "version") !== QUORUM_VERSION) {
    return { error: "invalid_schema_version" };
  }
  const decisionId = asDecisionId(own(raw, "decisionId"));
  if (decisionId === undefined) {
    return { error: "invalid_shape" };
  }
  if (decisionId !== requestedDecisionId) {
    return { error: "decision_mismatch" };
  }
  const artifactHash = asSha256(own(raw, "artifactHash"));
  if (artifactHash === undefined) {
    return { error: "invalid_shape" };
  }
  const threshold = asPositiveInteger(own(raw, "threshold"));
  const signaturesCount = asNonNegativeInteger(own(raw, "signaturesCount"));
  const quorumMet = own(raw, "quorumMet");
  if (threshold === undefined || signaturesCount === undefined || typeof quorumMet !== "boolean") {
    return { error: "invalid_shape" };
  }
  const artifact = own(raw, "artifact");
  if (validateLiabilityArtifactShape(artifact) !== null) {
    return { error: "proof_rejected" };
  }
  const artifactRecord = artifact as Record<string, unknown>;
  if (!isArtifactOutputSafe(artifactRecord)) {
    return { error: "proof_rejected" };
  }
  const canonical = canonicalizeArtifact(artifactRecord);
  if (canonical === null) {
    return { error: "proof_rejected" };
  }
  if (canonical.hash !== artifactHash) {
    return { error: "artifact_hash_mismatch" };
  }
  if (own(artifactRecord, "artifactId") !== decisionId) {
    return { error: "decision_mismatch" };
  }
  const rawSignatures = own(raw, "signatures");
  if (!Array.isArray(rawSignatures)) {
    return { error: "invalid_shape" };
  }
  if (rawSignatures.length > VALID8_MAX_SIGNATURE_ENTRIES) {
    return { error: "too_many_signatures" };
  }
  const signatures: Output[] = [];
  for (const item of rawSignatures) {
    if (!isPlainRecord(item)) {
      return { error: "proof_rejected" };
    }
    const witnessId = asId(own(item, "witnessId"));
    const kid = asId(own(item, "kid"));
    const signatureBase64Url = own(item, "signatureBase64Url");
    const algorithm = asEnum(own(item, "algorithm"), ["Ed25519"] as const);
    const signedAt = asTimestamp(own(item, "signedAt"));
    if (
      witnessId === undefined ||
      kid === undefined ||
      algorithm === undefined ||
      signedAt === undefined ||
      decodeBase64UrlStrict(signatureBase64Url, 86, 64) === null
    ) {
      return { error: "proof_rejected" };
    }
    signatures.push({
      witnessId,
      kid,
      algorithm,
      signatureBase64Url: signatureBase64Url as string,
      signedAt,
    });
  }
  return {
    bundle: {
      version: QUORUM_VERSION,
      decisionId,
      artifactHash,
      artifact: artifactRecord,
      threshold,
      signaturesCount,
      quorumMet,
      signatures,
    },
  };
};

/**
 * Maps a JWKS document to Ed25519 signing keys only
 *
 * @param raw - The untrusted JWKS document
 * @returns The mapped JWKS, or undefined when malformed
 */
export const mapJwks = (raw: unknown): Output | undefined => {
  const errorPart = mapKeyDocumentError(raw);
  if (errorPart !== undefined) {
    return errorPart;
  }
  if (!isPlainRecord(raw)) {
    return undefined;
  }
  const keys = own(raw, "keys");
  if (!Array.isArray(keys)) {
    return undefined;
  }
  const mappedKeys: Output[] = [];
  for (const item of keys) {
    if (mappedKeys.length >= VALID8_MAX_ARRAY_ITEMS) {
      break;
    }
    if (!isPlainRecord(item)) {
      continue;
    }
    const kid = asId(own(item, "kid"));
    const x = own(item, "x");
    if (
      own(item, "kty") !== "OKP" ||
      own(item, "crv") !== "Ed25519" ||
      own(item, "use") !== "sig" ||
      own(item, "alg") !== "EdDSA" ||
      kid === undefined ||
      decodeBase64UrlStrict(x, 43, 32) === null
    ) {
      continue;
    }
    mappedKeys.push({
      kty: "OKP",
      crv: "Ed25519",
      kid,
      x: x as string,
      use: "sig",
      alg: "EdDSA",
    });
  }
  return { keys: mappedKeys };
};

/**
 * Maps a clearance policy document to known intent binding comparisons only
 *
 * @param raw - The untrusted policy document
 * @returns The mapped policy, or undefined when malformed
 */
export const mapClearancePolicy = (raw: unknown): Output | undefined => {
  const errorPart = mapKeyDocumentError(raw);
  if (errorPart !== undefined) {
    return errorPart;
  }
  if (!isPlainRecord(raw)) {
    return undefined;
  }
  const intentBinding = own(raw, "intentBinding");
  if (!isPlainRecord(intentBinding)) {
    return undefined;
  }
  const comparisons = own(intentBinding, "comparisons");
  if (!Array.isArray(comparisons)) {
    return undefined;
  }
  const allowedFields = new Set(["resource", "network", "asset", "payTo", "maxAmount", "amount"]);
  const mappedComparisons: string[][] = [];
  for (const item of comparisons) {
    if (mappedComparisons.length >= VALID8_MAX_ARRAY_ITEMS) {
      break;
    }
    if (!Array.isArray(item) || item.length !== 3) {
      continue;
    }
    const [left, right, operator] = item;
    if (
      typeof left !== "string" ||
      typeof right !== "string" ||
      !allowedFields.has(left) ||
      !allowedFields.has(right) ||
      (operator !== "equals" && operator !== "at_least")
    ) {
      continue;
    }
    mappedComparisons.push([left, right, operator]);
  }
  return { intentBinding: { comparisons: mappedComparisons } };
};
