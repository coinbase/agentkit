import { createPublicKey, verify as cryptoVerify } from "crypto";
import { recoverTypedDataAddress } from "viem";
import { VALID8_ISSUER, VALID8_MAX_SIGNATURE_ENTRIES, VALID8_PATHS } from "./constants";
import { asAddress, asDecimal, asId, decodeBase64UrlStrict, isPlainRecord, own } from "./fields";
import {
  QUORUM_VERSION,
  canonicalizeArtifact,
  isArtifactOutputSafe,
  validateLiabilityArtifactShape,
} from "./artifact";
import { fetchValid8Json, isRecord } from "./utils";

const MAX_PROOF_DEPTH = 12;
const MAX_PROOF_NODES = 5000;
const MAX_PROOF_STRING_CHARS = 4096;
const MAX_PROOF_ARRAY_ITEMS = 200;
const MAX_PROOF_OBJECT_KEYS = 100;

/**
 * Checks that an input is bounded before any verification work starts
 *
 * @param value - The untrusted proof input
 * @returns True when the input is within the size, depth and type limits
 */
export const checkProofInput = (value: unknown): boolean => {
  let nodes = 0;
  const walk = (current: unknown, depth: number, seen: Set<object>): boolean => {
    nodes += 1;
    if (nodes > MAX_PROOF_NODES || depth > MAX_PROOF_DEPTH) {
      return false;
    }
    if (current === null || typeof current === "boolean") {
      return true;
    }
    if (typeof current === "string") {
      return current.length <= MAX_PROOF_STRING_CHARS;
    }
    if (typeof current === "number") {
      return Number.isFinite(current);
    }
    if (typeof current !== "object") {
      return false;
    }
    if (seen.has(current)) {
      return false;
    }
    if (Array.isArray(current)) {
      if (current.length > MAX_PROOF_ARRAY_ITEMS) {
        return false;
      }
      seen.add(current);
      for (const item of current) {
        if (item === undefined || !walk(item, depth + 1, seen)) {
          seen.delete(current);
          return false;
        }
      }
      seen.delete(current);
      return true;
    }
    if (!isPlainRecord(current)) {
      return false;
    }
    const keys = Object.keys(current);
    if (keys.length > MAX_PROOF_OBJECT_KEYS) {
      return false;
    }
    seen.add(current);
    for (const key of keys) {
      if (key.length > 256) {
        seen.delete(current);
        return false;
      }
      const entry = own(current, key);
      if (entry === undefined || !walk(entry, depth + 1, seen)) {
        seen.delete(current);
        return false;
      }
    }
    seen.delete(current);
    return true;
  };
  try {
    return walk(value, 0, new Set<object>());
  } catch {
    return false;
  }
};

/**
 * Fetches the Valid8 JWKS document using the bounded fetch helper
 *
 * @returns The parsed JWKS document or a local error code
 */
export interface JwksDocument {
  doc: Record<string, unknown> | null;
  error: string | null;
}

/**
 * Fetches the Valid8 JWKS document using the bounded fetch helper
 *
 * @returns The parsed JWKS document or a local error code
 */
export const fetchJwksDocument = async (): Promise<JwksDocument> => {
  const result = await fetchValid8Json(VALID8_PATHS.jwks, { method: "GET" });
  if (result.error !== null || result.status !== 200 || !isPlainRecord(result.json)) {
    return { doc: null, error: "jwks_unavailable" };
  }
  const keys = own(result.json, "keys");
  if (!Array.isArray(keys)) {
    return { doc: null, error: "jwks_unavailable" };
  }
  return { doc: result.json, error: null };
};

interface SelectedKey {
  raw?: Buffer;
  error?: string;
}

const selectJwk = (jwks: Record<string, unknown>, kid: string): SelectedKey => {
  const keys = own(jwks, "keys");
  if (!Array.isArray(keys)) {
    return { error: "jwks_unavailable" };
  }
  const matches: Record<string, unknown>[] = [];
  for (const entry of keys) {
    if (!isPlainRecord(entry)) {
      continue;
    }
    if (own(entry, "kid") === kid) {
      matches.push(entry);
    }
  }
  if (matches.length === 0) {
    return { error: "key_not_found" };
  }
  if (matches.length > 1) {
    return { error: "ambiguous_key" };
  }
  const jwk = matches[0];
  if (Object.prototype.hasOwnProperty.call(jwk, "d")) {
    return { error: "invalid_jwk" };
  }
  if (own(jwk, "kty") !== "OKP" || own(jwk, "crv") !== "Ed25519") {
    return { error: "invalid_jwk" };
  }
  if (own(jwk, "alg") !== undefined && own(jwk, "alg") !== "EdDSA") {
    return { error: "invalid_jwk" };
  }
  if (own(jwk, "use") !== undefined && own(jwk, "use") !== "sig") {
    return { error: "invalid_jwk" };
  }
  const raw = decodeBase64UrlStrict(own(jwk, "x"), 43, 32);
  if (raw === null || raw.every(byte => byte === 0)) {
    return { error: "invalid_jwk" };
  }
  return { raw };
};

const verifyEd25519Raw = (publicKeyRaw: Buffer, message: Buffer, signature: Buffer): boolean => {
  try {
    if (publicKeyRaw.length !== 32 || signature.length !== 64) {
      return false;
    }
    const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), publicKeyRaw]);
    const key = createPublicKey({ key: spki, format: "der", type: "spki" });
    return cryptoVerify(null, message, key, signature);
  } catch {
    return false;
  }
};

export interface LiabilityIntentValue {
  asset: string;
  maxAmount: string;
  network: string;
  payTo: string;
  resource: string;
}

export interface LiabilityVerificationResult {
  valid: boolean;
  signatureValid: boolean;
  signerRecognized: boolean;
  expired: boolean;
  decision: "ALLOW" | "HOLD" | "DENY" | null;
  intent: LiabilityIntentValue | null;
  evidenceDigest: string | null;
  keyId: string | null;
  error?: string;
}

const emptyLiabilityResult = (): LiabilityVerificationResult => ({
  valid: false,
  signatureValid: false,
  signerRecognized: false,
  expired: false,
  decision: null,
  intent: null,
  evidenceDigest: null,
  keyId: null,
});

const failedLiability = (error: string): LiabilityVerificationResult => ({
  ...emptyLiabilityResult(),
  error,
});

/**
 * Verifies a valid8.liability.v1 artifact locally with Ed25519
 *
 * @param artifact - The untrusted artifact
 * @param jwksInput - The fetched JWKS document, or undefined to fetch it
 * @param nowSec - The current Unix time in seconds
 * @returns The local verification result and the original artifact when it can be returned unchanged
 */
export const verifyLiabilityArtifactLocal = async (
  artifact: unknown,
  jwksInput?: JwksDocument,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<{ result: LiabilityVerificationResult; artifact: Record<string, unknown> | null }> => {
  try {
    if (!checkProofInput(artifact)) {
      return { result: failedLiability("invalid_shape"), artifact: null };
    }
    const shapeError = validateLiabilityArtifactShape(artifact);
    if (shapeError !== null) {
      return { result: failedLiability(shapeError), artifact: null };
    }
    const record = artifact as Record<string, unknown>;
    if (own(record, "issuer") !== VALID8_ISSUER) {
      return { result: failedLiability("invalid_issuer"), artifact: null };
    }
    const signature = decodeBase64UrlStrict(own(record, "signature"), 86, 64);
    if (signature === null) {
      return { result: failedLiability("malformed_signature"), artifact: null };
    }
    const canonical = canonicalizeArtifact(record);
    if (canonical === null) {
      return { result: failedLiability("invalid_shape"), artifact: null };
    }
    const jwks = jwksInput ?? (await fetchJwksDocument());
    if (jwks.error !== null || jwks.doc === null) {
      return { result: failedLiability(jwks.error ?? "jwks_unavailable"), artifact: null };
    }
    const keyId = own(record, "keyId") as string;
    const selected = selectJwk(jwks.doc, keyId);
    if (selected.raw === undefined) {
      return { result: failedLiability(selected.error ?? "key_not_found"), artifact: null };
    }
    const signatureValid = verifyEd25519Raw(selected.raw, canonical.payload, signature);
    if (!signatureValid) {
      return { result: failedLiability("invalid_signature"), artifact: null };
    }
    const expiresAtUnix = own(record, "expiresAtUnix") as number;
    const expired = expiresAtUnix <= nowSec;
    const intentRecord = own(record, "intent") as Record<string, unknown>;
    const intent: LiabilityIntentValue = {
      asset: own(intentRecord, "asset") as string,
      maxAmount: own(intentRecord, "maxAmount") as string,
      network: own(intentRecord, "network") as string,
      payTo: own(intentRecord, "payTo") as string,
      resource: own(intentRecord, "resource") as string,
    };
    const decision = own(record, "decision") as "ALLOW" | "HOLD" | "DENY";
    const evidenceDigest = own(record, "evidenceDigest") as string;
    if (!isArtifactOutputSafe(record)) {
      return {
        result: {
          ...emptyLiabilityResult(),
          signatureValid: true,
          signerRecognized: true,
          expired,
          error: "proof_rejected",
        },
        artifact: null,
      };
    }
    const result: LiabilityVerificationResult = {
      valid: !expired,
      signatureValid: true,
      signerRecognized: true,
      expired,
      decision,
      intent,
      evidenceDigest,
      keyId,
    };
    if (expired) {
      result.error = "expired";
    }
    return { result, artifact: record };
  } catch {
    return { result: failedLiability("verification_failed"), artifact: null };
  }
};

export interface RejectedSignature {
  witnessId?: string;
  reason: string;
}

export interface QuorumVerificationResult {
  valid: boolean;
  quorumMet: boolean;
  validSignaturesCount: number;
  requiredThreshold: number;
  verifiedWitnessIds: string[];
  rejectedSignatures: RejectedSignature[];
  artifactValid: boolean;
  artifactSignatureValid: boolean;
  artifactExpired: boolean;
  artifactDecision: "ALLOW" | "HOLD" | "DENY" | null;
  artifactIntent: LiabilityIntentValue | null;
  artifactEvidenceDigest: string | null;
  artifactKeyId: string | null;
  artifactSignerRecognized: boolean;
  error?: string;
}

const emptyQuorumResult = (): QuorumVerificationResult => ({
  valid: false,
  quorumMet: false,
  validSignaturesCount: 0,
  requiredThreshold: 1,
  verifiedWitnessIds: [],
  rejectedSignatures: [],
  artifactValid: false,
  artifactSignatureValid: false,
  artifactExpired: false,
  artifactDecision: null,
  artifactIntent: null,
  artifactEvidenceDigest: null,
  artifactKeyId: null,
  artifactSignerRecognized: false,
});

interface DirectoryWitness {
  witnessId: string;
  kid: string | undefined;
  algorithm: string | undefined;
  status: string | undefined;
  publicKeyBase64Url: string;
  rawKey: Buffer;
}

const parseWitnessDirectory = (
  doc: unknown,
): { witnesses: DirectoryWitness[]; threshold: number } | null => {
  if (!checkProofInput(doc) || !isPlainRecord(doc)) {
    return null;
  }
  if (own(doc, "version") !== QUORUM_VERSION) {
    return null;
  }
  const threshold = own(doc, "threshold");
  if (typeof threshold !== "number" || !Number.isInteger(threshold) || threshold < 1) {
    return null;
  }
  const rawWitnesses = own(doc, "witnesses");
  if (!Array.isArray(rawWitnesses)) {
    return null;
  }
  const witnesses: DirectoryWitness[] = [];
  const seenIds = new Set<string>();
  for (const item of rawWitnesses) {
    if (!isPlainRecord(item)) {
      return null;
    }
    const witnessId = asId(own(item, "witnessId"));
    if (witnessId === undefined || seenIds.has(witnessId)) {
      return null;
    }
    seenIds.add(witnessId);
    const rawKey = decodeBase64UrlStrict(own(item, "publicKeyBase64Url"), 43, 32);
    if (rawKey === null || rawKey.every(byte => byte === 0)) {
      return null;
    }
    const kid = asId(own(item, "kid"));
    const algorithm = own(item, "algorithm");
    const status = own(item, "status");
    witnesses.push({
      witnessId,
      kid,
      algorithm: typeof algorithm === "string" ? algorithm : undefined,
      status: typeof status === "string" ? status : undefined,
      publicKeyBase64Url: own(item, "publicKeyBase64Url") as string,
      rawKey,
    });
  }
  return { witnesses, threshold };
};

/**
 * Verifies a valid8.quorum.v1 bundle locally with Ed25519 quorum rules and the embedded artifact signature
 *
 * @param bundle - The untrusted quorum bundle
 * @param jwksInput - The fetched JWKS document, or undefined to fetch it
 * @param nowSec - The current Unix time in seconds
 * @returns The local quorum verification result
 */
export const verifyQuorumBundleLocal = async (
  bundle: unknown,
  jwksInput?: JwksDocument,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<QuorumVerificationResult> => {
  try {
    if (!checkProofInput(bundle) || !isPlainRecord(bundle)) {
      return { ...emptyQuorumResult(), error: "invalid_bundle" };
    }
    if (own(bundle, "version") !== QUORUM_VERSION) {
      return { ...emptyQuorumResult(), error: "invalid_schema_version" };
    }
    const decisionId = asId(own(bundle, "decisionId"));
    const artifactHash = own(bundle, "artifactHash");
    const bundleThreshold = own(bundle, "threshold");
    const rawSignatures = own(bundle, "signatures");
    if (
      decisionId === undefined ||
      typeof artifactHash !== "string" ||
      !/^sha256:[0-9a-f]{64}$/.test(artifactHash) ||
      typeof bundleThreshold !== "number" ||
      !Number.isInteger(bundleThreshold) ||
      bundleThreshold < 1 ||
      !Array.isArray(rawSignatures)
    ) {
      return { ...emptyQuorumResult(), error: "invalid_shape" };
    }
    if (rawSignatures.length > VALID8_MAX_SIGNATURE_ENTRIES) {
      return {
        ...emptyQuorumResult(),
        requiredThreshold: bundleThreshold,
        error: "too_many_signatures",
      };
    }
    const artifact = own(bundle, "artifact");
    if (validateLiabilityArtifactShape(artifact) !== null || !isPlainRecord(artifact)) {
      return {
        ...emptyQuorumResult(),
        requiredThreshold: bundleThreshold,
        error: "invalid_artifact",
      };
    }
    if (own(artifact, "artifactId") !== decisionId) {
      return {
        ...emptyQuorumResult(),
        requiredThreshold: bundleThreshold,
        error: "decision_mismatch",
      };
    }
    const canonical = canonicalizeArtifact(artifact);
    if (canonical === null) {
      return {
        ...emptyQuorumResult(),
        requiredThreshold: bundleThreshold,
        error: "invalid_artifact",
      };
    }
    if (canonical.hash !== artifactHash) {
      return {
        ...emptyQuorumResult(),
        requiredThreshold: bundleThreshold,
        error: "artifact_hash_mismatch",
      };
    }

    const base: QuorumVerificationResult = {
      ...emptyQuorumResult(),
      requiredThreshold: bundleThreshold,
    };

    const directoryResult = await fetchValid8Json(VALID8_PATHS.witnesses, { method: "GET" });
    if (
      directoryResult.error !== null ||
      directoryResult.status !== 200 ||
      !isRecord(directoryResult.json)
    ) {
      return { ...base, error: "witnesses_unavailable" };
    }
    const directory = parseWitnessDirectory(directoryResult.json);
    if (directory === null) {
      return { ...base, error: "invalid_directory" };
    }
    const requiredThreshold = Math.max(1, bundleThreshold, directory.threshold);
    base.requiredThreshold = requiredThreshold;

    const byId = new Map<string, DirectoryWitness>();
    for (const witness of directory.witnesses) {
      byId.set(witness.witnessId, witness);
    }
    const seenWitnessIds = new Set<string>();
    const seenKeys = new Set<string>();
    const verifiedWitnessIds: string[] = [];
    const rejectedSignatures: RejectedSignature[] = [];

    const reject = (reason: string, witnessId?: string): void => {
      const entry: RejectedSignature = { reason };
      if (witnessId !== undefined) {
        entry.witnessId = witnessId;
      }
      rejectedSignatures.push(entry);
    };

    for (const raw of rawSignatures) {
      if (!isPlainRecord(raw)) {
        reject("invalid_signature_entry");
        continue;
      }
      const witnessId = asId(own(raw, "witnessId"));
      if (witnessId === undefined) {
        reject("invalid_signature_entry");
        continue;
      }
      if (own(raw, "algorithm") !== "Ed25519") {
        reject("invalid_algorithm", witnessId);
        continue;
      }
      const kid = asId(own(raw, "kid"));
      if (own(raw, "kid") !== undefined && kid === undefined) {
        reject("invalid_signature_entry", witnessId);
        continue;
      }
      const witness = byId.get(witnessId);
      if (witness === undefined) {
        reject("unknown_witness", witnessId);
        continue;
      }
      if (kid !== undefined && witness.kid !== kid) {
        reject("witness_kid_mismatch", witnessId);
        continue;
      }
      if (witness.status !== "active") {
        reject("witness_not_active", witnessId);
        continue;
      }
      if (witness.algorithm !== "Ed25519") {
        reject("witness_wrong_algorithm", witnessId);
        continue;
      }
      const suppliedKey = own(raw, "publicKeyBase64Url");
      if (
        Object.prototype.hasOwnProperty.call(raw, "publicKeyBase64Url") &&
        suppliedKey !== witness.publicKeyBase64Url
      ) {
        reject("public_key_mismatch", witnessId);
        continue;
      }
      if (seenWitnessIds.has(witnessId)) {
        reject("duplicate_witness", witnessId);
        continue;
      }
      const keyHex = witness.rawKey.toString("hex");
      if (seenKeys.has(keyHex)) {
        reject("duplicate_public_key", witnessId);
        continue;
      }
      const signature = decodeBase64UrlStrict(own(raw, "signatureBase64Url"), 86, 64);
      if (signature === null) {
        reject("malformed_signature", witnessId);
        continue;
      }
      if (!verifyEd25519Raw(witness.rawKey, canonical.payload, signature)) {
        reject("invalid_signature", witnessId);
        continue;
      }
      seenWitnessIds.add(witnessId);
      seenKeys.add(keyHex);
      verifiedWitnessIds.push(witnessId);
    }

    const artifactVerification = await verifyLiabilityArtifactLocal(artifact, jwksInput, nowSec);
    const artifactValid = artifactVerification.result.valid;
    const artifactSignatureValid = artifactVerification.result.signatureValid;
    const artifactExpired = artifactVerification.result.expired;
    const quorumMet = verifiedWitnessIds.length >= requiredThreshold;
    let error: string | undefined;
    if (!quorumMet) {
      error = "quorum_not_met";
    } else if (!artifactValid) {
      error = artifactVerification.result.error ?? "artifact_invalid";
    }
    const result: QuorumVerificationResult = {
      valid: quorumMet && artifactValid,
      quorumMet,
      validSignaturesCount: verifiedWitnessIds.length,
      requiredThreshold,
      verifiedWitnessIds,
      rejectedSignatures,
      artifactValid,
      artifactSignatureValid,
      artifactExpired,
      artifactDecision: artifactVerification.result.decision,
      artifactIntent: artifactVerification.result.intent,
      artifactEvidenceDigest: artifactVerification.result.evidenceDigest,
      artifactKeyId: artifactVerification.result.keyId,
      artifactSignerRecognized: artifactVerification.result.signerRecognized,
    };
    if (error !== undefined) {
      result.error = error;
    }
    return result;
  } catch {
    return { ...emptyQuorumResult(), error: "verification_failed" };
  }
};

const CLEARANCE_PASS_TYPES = {
  ClearancePass: [
    { name: "smartAccount", type: "address" },
    { name: "target", type: "address" },
    { name: "token", type: "address" },
    { name: "maxAmount", type: "uint256" },
    { name: "validUntil", type: "uint64" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

const UINT256_MAX = 2n ** 256n - 1n;
const UINT64_MAX = 2n ** 64n - 1n;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

const isNonZeroAddress = (value: unknown): value is `0x${string}` => {
  const address = asAddress(value);
  return address !== undefined && address.toLowerCase() !== ZERO_ADDRESS;
};

const isTypesDefinitionValid = (value: unknown): boolean => {
  if (!isPlainRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== "ClearancePass") {
    return false;
  }
  const fields = own(value, "ClearancePass");
  if (!Array.isArray(fields) || fields.length !== CLEARANCE_PASS_TYPES.ClearancePass.length) {
    return false;
  }
  for (let index = 0; index < CLEARANCE_PASS_TYPES.ClearancePass.length; index += 1) {
    const expected = CLEARANCE_PASS_TYPES.ClearancePass[index];
    const actual = fields[index];
    if (!isPlainRecord(actual)) {
      return false;
    }
    const actualKeys = Object.keys(actual);
    if (
      actualKeys.length !== 2 ||
      own(actual, "name") !== expected.name ||
      own(actual, "type") !== expected.type
    ) {
      return false;
    }
  }
  return true;
};

export interface ClearancePassVerificationResult {
  valid: boolean;
  signatureValid: boolean;
  signerRecognized: boolean;
  expired: boolean;
  error?: string;
}

const emptyPassResult = (): ClearancePassVerificationResult => ({
  valid: false,
  signatureValid: false,
  signerRecognized: false,
  expired: false,
});

const passShapeValid = (value: unknown): boolean => {
  if (!isPlainRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  const allowed = new Set([
    "signer",
    "chainId",
    "verifyingContract",
    "primaryType",
    "domain",
    "types",
    "message",
    "signature",
  ]);
  if (keys.some(key => !allowed.has(key)) || keys.length < 7) {
    return false;
  }
  for (const required of [
    "signer",
    "chainId",
    "verifyingContract",
    "primaryType",
    "domain",
    "message",
    "signature",
  ]) {
    if (!Object.prototype.hasOwnProperty.call(value, required)) {
      return false;
    }
  }
  if (own(value, "primaryType") !== "ClearancePass") {
    return false;
  }
  if (
    Object.prototype.hasOwnProperty.call(value, "types") &&
    !isTypesDefinitionValid(own(value, "types"))
  ) {
    return false;
  }
  const chainId = own(value, "chainId");
  if (
    typeof chainId !== "number" ||
    !Number.isInteger(chainId) ||
    chainId <= 0 ||
    !Number.isSafeInteger(chainId)
  ) {
    return false;
  }
  if (
    !isNonZeroAddress(own(value, "signer")) ||
    !isNonZeroAddress(own(value, "verifyingContract"))
  ) {
    return false;
  }
  const domain = own(value, "domain");
  if (!isPlainRecord(domain)) {
    return false;
  }
  const domainKeys = Object.keys(domain);
  if (
    domainKeys.length !== 4 ||
    !["name", "version", "chainId", "verifyingContract"].every(key =>
      Object.prototype.hasOwnProperty.call(domain, key),
    )
  ) {
    return false;
  }
  if (own(domain, "name") !== "Valid8KernelHook" || own(domain, "version") !== "1") {
    return false;
  }
  if (own(domain, "chainId") !== chainId) {
    return false;
  }
  if (
    !isNonZeroAddress(own(domain, "verifyingContract")) ||
    (own(domain, "verifyingContract") as string).toLowerCase() !==
      (own(value, "verifyingContract") as string).toLowerCase()
  ) {
    return false;
  }
  const message = own(value, "message");
  if (!isPlainRecord(message)) {
    return false;
  }
  const messageKeys = Object.keys(message);
  if (
    messageKeys.length !== 6 ||
    !["smartAccount", "target", "token", "maxAmount", "validUntil", "nonce"].every(key =>
      Object.prototype.hasOwnProperty.call(message, key),
    )
  ) {
    return false;
  }
  if (
    !isNonZeroAddress(own(message, "smartAccount")) ||
    !isNonZeroAddress(own(message, "target")) ||
    !isNonZeroAddress(own(message, "token"))
  ) {
    return false;
  }
  const maxAmount = asDecimal(own(message, "maxAmount"));
  const validUntil = asDecimal(own(message, "validUntil"));
  if (maxAmount === undefined || validUntil === undefined) {
    return false;
  }
  try {
    if (BigInt(maxAmount) > UINT256_MAX || BigInt(validUntil) > UINT64_MAX) {
      return false;
    }
  } catch {
    return false;
  }
  const nonce = own(message, "nonce");
  if (typeof nonce !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(nonce)) {
    return false;
  }
  const signature = own(value, "signature");
  if (typeof signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(signature)) {
    return false;
  }
  return true;
};

const fetchRecognizedSigners = async (): Promise<{
  signers: Set<string> | null;
  error: string;
}> => {
  const result = await fetchValid8Json(VALID8_PATHS.signers, { method: "GET" });
  if (result.error !== null || result.status !== 200 || !isPlainRecord(result.json)) {
    return { signers: null, error: "signers_unavailable" };
  }
  const doc = result.json;
  const signerSets = own(doc, "signerSets");
  if (!Array.isArray(signerSets)) {
    return { signers: null, error: "signers_unavailable" };
  }
  const activeEntries = signerSets.filter(
    entry => isPlainRecord(entry) && own(entry, "status") === "active",
  ) as Record<string, unknown>[];
  const activeEpoch = own(doc, "activeSignerEpoch");
  const epochEntries =
    typeof activeEpoch === "number" && Number.isInteger(activeEpoch)
      ? activeEntries.filter(entry => own(entry, "epoch") === activeEpoch)
      : [];
  const selected = epochEntries.length > 0 ? epochEntries : activeEntries;
  const recognized = new Set<string>();
  for (const entry of selected) {
    const list = own(entry, "signers");
    if (!Array.isArray(list)) {
      continue;
    }
    for (const candidate of list) {
      const address = asAddress(candidate);
      if (address !== undefined) {
        recognized.add(address.toLowerCase());
      }
    }
  }
  if (recognized.size === 0) {
    return { signers: null, error: "signer_unavailable" };
  }
  return { signers: recognized, error: "" };
};

/**
 * Verifies an EIP-712 ClearancePass locally with viem and the published signer list
 *
 * @param pass - The untrusted ClearancePass object
 * @param nowSec - The current Unix time in seconds
 * @returns The local verification result and the original pass when it can be returned unchanged
 */
export const verifyClearancePassLocal = async (
  pass: unknown,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<{ result: ClearancePassVerificationResult; pass: Record<string, unknown> | null }> => {
  try {
    if (!checkProofInput(pass) || !passShapeValid(pass)) {
      return { result: { ...emptyPassResult(), error: "invalid_shape" }, pass: null };
    }
    const record = pass as Record<string, unknown>;
    const message = own(record, "message") as Record<string, unknown>;
    const signer = own(record, "signer") as string;
    const verifyingContract = own(record, "verifyingContract") as `0x${string}`;
    const chainId = own(record, "chainId") as number;
    let recovered: string;
    try {
      recovered = await recoverTypedDataAddress({
        domain: {
          name: "Valid8KernelHook",
          version: "1",
          chainId,
          verifyingContract,
        },
        types: CLEARANCE_PASS_TYPES,
        primaryType: "ClearancePass",
        message: {
          smartAccount: own(message, "smartAccount") as `0x${string}`,
          target: own(message, "target") as `0x${string}`,
          token: own(message, "token") as `0x${string}`,
          maxAmount: BigInt(own(message, "maxAmount") as string),
          validUntil: BigInt(own(message, "validUntil") as string),
          nonce: own(message, "nonce") as `0x${string}`,
        },
        signature: own(record, "signature") as `0x${string}`,
      });
    } catch {
      return { result: { ...emptyPassResult(), error: "invalid_signature" }, pass: null };
    }
    const signatureValid = recovered.toLowerCase() === signer.toLowerCase();
    const recognized = await fetchRecognizedSigners();
    if (recognized.signers === null) {
      return {
        result: {
          ...emptyPassResult(),
          signatureValid,
          error: recognized.error,
        },
        pass: null,
      };
    }
    const signerRecognized = recognized.signers.has(recovered.toLowerCase());
    const validUntil = BigInt(own(message, "validUntil") as string);
    const expired = validUntil <= BigInt(nowSec);
    const valid = signatureValid && signerRecognized && !expired;
    const result: ClearancePassVerificationResult = {
      valid,
      signatureValid,
      signerRecognized,
      expired,
    };
    if (!signatureValid) {
      result.error = "invalid_signature";
    } else if (!signerRecognized) {
      result.error = "signer_not_recognized";
    } else if (expired) {
      result.error = "expired";
    }
    return { result, pass: signatureValid && signerRecognized ? record : null };
  } catch {
    return { result: { ...emptyPassResult(), error: "verification_failed" }, pass: null };
  }
};
