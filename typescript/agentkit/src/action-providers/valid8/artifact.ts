import { createHash } from "crypto";
import canonicalize from "canonicalize";
import {
  asAssetValue,
  asCaip2,
  asDecimal,
  asId,
  asSha256,
  asTimestamp,
  asUrl,
  decodeBase64UrlStrict,
  isPlainRecord,
  own,
} from "./fields";
import { VALID8_ISSUER, VALID8_MAX_ARRAY_ITEMS } from "./constants";

/**
 * Schema version for Valid8 liability artifacts
 */
export const LIABILITY_SCHEMA_VERSION = "valid8.liability.v1";

/**
 * Schema version for Valid8 quorum bundles
 */
export const QUORUM_VERSION = "valid8.quorum.v1";

/**
 * Exact top level fields of a liability artifact
 */
export const LIABILITY_TOP_KEYS = [
  "schemaVersion",
  "artifactId",
  "issuedAt",
  "issuedAtUnix",
  "expiresAt",
  "expiresAtUnix",
  "issuer",
  "keyId",
  "decision",
  "reasonCodes",
  "intent",
  "policyVersion",
  "evidenceDigest",
  "signature",
] as const;

/**
 * Exact fields of a liability artifact intent
 */
export const LIABILITY_INTENT_KEYS = [
  "asset",
  "maxAmount",
  "network",
  "payTo",
  "resource",
] as const;

/**
 * Types of Valid8 liability decisions
 */
export const LIABILITY_DECISIONS = ["ALLOW", "HOLD", "DENY"] as const;

/**
 * Checks that a string has no unpaired UTF-16 surrogate
 *
 * @param value - The string to check
 * @returns True when the string has no unpaired surrogate
 */
const hasValidSurrogates = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        index += 1;
        continue;
      }
      return false;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
};

/**
 * Checks that a value can be represented as strict RFC 8785 JSON
 *
 * @param value - The value to check
 * @param seen - The objects on the current path
 * @param depth - The current depth
 * @returns True when the value is valid JSON for JCS
 */
const isJcsValue = (value: unknown, seen: Set<object>, depth: number): boolean => {
  if (depth > 32) {
    return false;
  }
  if (value === null || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "string") {
    return hasValidSurrogates(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return false;
    }
    if (Number.isInteger(value) && Math.abs(value) >= 2 ** 53) {
      return false;
    }
    return true;
  }
  if (typeof value !== "object") {
    return false;
  }
  if (seen.has(value)) {
    return false;
  }
  if (Array.isArray(value)) {
    seen.add(value);
    for (const item of value) {
      if (item === undefined || !isJcsValue(item, seen, depth + 1)) {
        seen.delete(value);
        return false;
      }
    }
    seen.delete(value);
    return true;
  }
  if (!isPlainRecord(value)) {
    return false;
  }
  seen.add(value);
  const keys = Object.keys(value);
  for (const key of keys) {
    if (!hasValidSurrogates(key)) {
      seen.delete(value);
      return false;
    }
    const entry = own(value, key);
    if (entry === undefined || !isJcsValue(entry, seen, depth + 1)) {
      seen.delete(value);
      return false;
    }
  }
  seen.delete(value);
  return true;
};

/**
 * Validates the exact shape of a valid8.liability.v1 artifact
 *
 * @param value - The untrusted artifact
 * @returns A local error code, or null when the shape is valid
 */
export const validateLiabilityArtifactShape = (value: unknown): string | null => {
  if (!isPlainRecord(value)) {
    return "invalid_shape";
  }
  const schemaVersion = own(value, "schemaVersion");
  if (schemaVersion !== LIABILITY_SCHEMA_VERSION) {
    return "invalid_schema_version";
  }
  const keys = Object.keys(value);
  if (
    keys.length !== LIABILITY_TOP_KEYS.length ||
    !LIABILITY_TOP_KEYS.every(key => Object.prototype.hasOwnProperty.call(value, key))
  ) {
    return "invalid_shape";
  }
  const nonEmptyString = (key: string): boolean => {
    const entry = own(value, key);
    return typeof entry === "string" && entry.length > 0;
  };
  if (!nonEmptyString("artifactId")) {
    return "invalid_shape";
  }
  if (typeof own(value, "issuedAt") !== "string" || typeof own(value, "expiresAt") !== "string") {
    return "invalid_shape";
  }
  const issuedAtUnix = own(value, "issuedAtUnix");
  const expiresAtUnix = own(value, "expiresAtUnix");
  if (
    typeof issuedAtUnix !== "number" ||
    !Number.isFinite(issuedAtUnix) ||
    !Number.isInteger(issuedAtUnix) ||
    typeof expiresAtUnix !== "number" ||
    !Number.isFinite(expiresAtUnix) ||
    !Number.isInteger(expiresAtUnix)
  ) {
    return "invalid_shape";
  }
  if (!nonEmptyString("issuer")) {
    return "invalid_shape";
  }
  if (!nonEmptyString("keyId")) {
    return "invalid_shape";
  }
  const decision = own(value, "decision");
  if (decision !== "ALLOW" && decision !== "HOLD" && decision !== "DENY") {
    return "invalid_shape";
  }
  const reasonCodes = own(value, "reasonCodes");
  if (!Array.isArray(reasonCodes) || !reasonCodes.every(item => typeof item === "string")) {
    return "invalid_shape";
  }
  const intent = own(value, "intent");
  if (!isPlainRecord(intent)) {
    return "invalid_shape";
  }
  const intentKeys = Object.keys(intent);
  if (
    intentKeys.length !== LIABILITY_INTENT_KEYS.length ||
    !LIABILITY_INTENT_KEYS.every(key => Object.prototype.hasOwnProperty.call(intent, key))
  ) {
    return "invalid_shape";
  }
  for (const key of LIABILITY_INTENT_KEYS) {
    const entry = own(intent, key);
    if (typeof entry !== "string" || entry.length === 0) {
      return "invalid_shape";
    }
  }
  if (!nonEmptyString("policyVersion")) {
    return "invalid_shape";
  }
  if (typeof own(value, "evidenceDigest") !== "string") {
    return "invalid_shape";
  }
  if (!/^sha256:[0-9a-f]{64}$/.test(own(value, "evidenceDigest") as string)) {
    return "invalid_shape";
  }
  if (typeof own(value, "signature") !== "string") {
    return "invalid_shape";
  }
  const issuedMs = Date.parse(own(value, "issuedAt") as string);
  const expiresMs = Date.parse(own(value, "expiresAt") as string);
  if (!Number.isFinite(issuedMs) || !Number.isFinite(expiresMs)) {
    return "invalid_shape";
  }
  if (
    issuedAtUnix !== Math.floor(issuedMs / 1000) ||
    expiresAtUnix !== Math.floor(expiresMs / 1000) ||
    expiresAtUnix <= issuedAtUnix
  ) {
    return "invalid_shape";
  }
  return null;
};

/**
 * Builds the canonical unsigned bytes and hash for a liability artifact
 *
 * @param artifact - The validated liability artifact
 * @returns The canonical bytes and hash, or null when canonicalization fails
 */
export const canonicalizeArtifact = (
  artifact: Record<string, unknown>,
): { payload: Buffer; hash: string } | null => {
  const unsigned = Object.create(null) as Record<string, unknown>;
  for (const key of LIABILITY_TOP_KEYS) {
    if (key === "signature") {
      continue;
    }
    unsigned[key] = own(artifact, key);
  }
  if (!isJcsValue(unsigned, new Set<object>(), 0)) {
    return null;
  }
  try {
    const canonical = canonicalize(unsigned);
    if (typeof canonical !== "string") {
      return null;
    }
    const payload = Buffer.from(canonical, "utf8");
    const hash = `sha256:${createHash("sha256").update(canonical, "utf8").digest("hex")}`;
    return { payload, hash };
  } catch {
    return null;
  }
};

/**
 * Checks that a liability artifact satisfies all output field rules and stays unchanged
 *
 * @param artifact - The validated liability artifact
 * @returns True when the artifact can be returned exactly as received
 */
export const isArtifactOutputSafe = (artifact: Record<string, unknown>): boolean => {
  if (own(artifact, "schemaVersion") !== LIABILITY_SCHEMA_VERSION) {
    return false;
  }
  if (asId(own(artifact, "artifactId")) === undefined) {
    return false;
  }
  const issuedAt = own(artifact, "issuedAt");
  const expiresAt = own(artifact, "expiresAt");
  if (typeof issuedAt !== "string" || typeof expiresAt !== "string") {
    return false;
  }
  if (asTimestamp(issuedAt) !== issuedAt || asTimestamp(expiresAt) !== expiresAt) {
    return false;
  }
  if (own(artifact, "issuer") !== VALID8_ISSUER) {
    return false;
  }
  if (asId(own(artifact, "keyId")) === undefined) {
    return false;
  }
  const decision = own(artifact, "decision");
  if (decision !== "ALLOW" && decision !== "HOLD" && decision !== "DENY") {
    return false;
  }
  const reasonCodes = own(artifact, "reasonCodes");
  if (
    !Array.isArray(reasonCodes) ||
    reasonCodes.length > VALID8_MAX_ARRAY_ITEMS ||
    !reasonCodes.every(item => asId(item) !== undefined)
  ) {
    return false;
  }
  const intent = own(artifact, "intent");
  if (!isPlainRecord(intent)) {
    return false;
  }
  if (
    asAssetValue(own(intent, "asset")) === undefined ||
    asDecimal(own(intent, "maxAmount")) === undefined ||
    asCaip2(own(intent, "network")) === undefined ||
    asAssetValue(own(intent, "payTo")) === undefined ||
    asUrl(own(intent, "resource"), true) === undefined
  ) {
    return false;
  }
  if (asSha256(own(artifact, "policyVersion")) === undefined) {
    return false;
  }
  if (asSha256(own(artifact, "evidenceDigest")) === undefined) {
    return false;
  }
  if (decodeBase64UrlStrict(own(artifact, "signature"), 86, 64) === null) {
    return false;
  }
  return true;
};
