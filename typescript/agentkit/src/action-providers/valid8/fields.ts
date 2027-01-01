import { sanitizeOnchainMetadata } from "../../utils";
import {
  VALID8_MAX_HOST_CHARS,
  VALID8_MAX_LABEL_CHARS,
  VALID8_MAX_STRING_CHARS,
  VALID8_MAX_URL_CHARS,
} from "./constants";

/**
 * Checks if a value is a non-null object that is not an array
 *
 * @param value - The value to check
 * @returns True when the value is a record
 */
export const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * Reads an own property from a record and ignores inherited keys
 *
 * @param record - The record to read
 * @param key - The property name
 * @returns The own value, or undefined
 */
export const own = (record: Record<string, unknown>, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;

const ID_REGEX = /^[A-Za-z0-9_.:-]{1,128}$/;
const DECISION_ID_REGEX = /^[A-Za-z0-9_-]{1,128}$/;
const CODE_REGEX = /^[a-z0-9_]{1,64}$/;
const SHA256_REGEX = /^sha256:[0-9a-f]{64}$/;
const HASH64_REGEX = /^0x[0-9a-fA-F]{64}$/;
const HASH_OPTIONAL_PREFIX_REGEX = /^(0x)?[0-9a-fA-F]{64}$/;
const ADDRESS_REGEX = /^0x[0-9a-fA-F]{40}$/;
const CAIP2_REGEX = /^[a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,64}$/;
const DECIMAL_REGEX = /^[0-9]{1,78}$/;
const ASSET_REGEX = /^[A-Za-z0-9_.:-]{1,128}$/;
const HOST_REGEX =
  /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*(?::[0-9]{1,5})?$/;
const ISO_TIMESTAMP_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const BASE64URL_43_REGEX = /^[A-Za-z0-9_-]{43}$/;
const BASE64URL_86_REGEX = /^[A-Za-z0-9_-]{86}$/;
const UNSAFE_CHAR_REGEX = /[\s\p{Cc}]/u;

/**
 * Checks that a signed string is unchanged by the shared sanitizer
 *
 * @param value - The string to check
 * @param maxLength - The maximum length for the field
 * @returns True when the value is safe to return unchanged
 */
export const isCleanSignedString = (value: string, maxLength: number): boolean =>
  value.length > 0 &&
  value.length <= maxLength &&
  sanitizeOnchainMetadata(value, maxLength) === value;

/**
 * Validates a restricted identifier
 *
 * @param value - The untrusted value
 * @returns The value, or undefined
 */
export const asId = (value: unknown): string | undefined =>
  typeof value === "string" && ID_REGEX.test(value) && isCleanSignedString(value, 128)
    ? value
    : undefined;

/**
 * Validates a quorum decision identifier
 *
 * @param value - The untrusted value
 * @returns The value, or undefined
 */
export const asDecisionId = (value: unknown): string | undefined =>
  typeof value === "string" && DECISION_ID_REGEX.test(value) && isCleanSignedString(value, 128)
    ? value
    : undefined;

/**
 * Validates a short lowercase status code
 *
 * @param value - The untrusted value
 * @returns The value, or undefined
 */
export const asCode = (value: unknown): string | undefined =>
  typeof value === "string" && CODE_REGEX.test(value) ? value : undefined;

/**
 * Validates a sha256 digest
 *
 * @param value - The untrusted value
 * @returns The value, or undefined
 */
export const asSha256 = (value: unknown): string | undefined =>
  typeof value === "string" && SHA256_REGEX.test(value) ? value : undefined;

/**
 * Validates a 0x prefixed 32 byte hash
 *
 * @param value - The untrusted value
 * @returns The value, or undefined
 */
export const asHash0x = (value: unknown): string | undefined =>
  typeof value === "string" && HASH64_REGEX.test(value) ? value : undefined;

/**
 * Validates a 32 byte hash with an optional 0x prefix
 *
 * @param value - The untrusted value
 * @returns The value, or undefined
 */
export const asHash = (value: unknown): string | undefined =>
  typeof value === "string" && HASH_OPTIONAL_PREFIX_REGEX.test(value) ? value : undefined;

/**
 * Validates an EVM address
 *
 * @param value - The untrusted value
 * @returns The value, or undefined
 */
export const asAddress = (value: unknown): string | undefined =>
  typeof value === "string" && ADDRESS_REGEX.test(value) ? value : undefined;

/**
 * Validates a CAIP-2 network identifier
 *
 * @param value - The untrusted value
 * @returns The value, or undefined
 */
export const asCaip2 = (value: unknown): string | undefined =>
  typeof value === "string" && CAIP2_REGEX.test(value) ? value : undefined;

/**
 * Validates a decimal integer string
 *
 * @param value - The untrusted value
 * @returns The value, or undefined
 */
export const asDecimal = (value: unknown): string | undefined =>
  typeof value === "string" && DECIMAL_REGEX.test(value) ? value : undefined;

/**
 * Validates a payment asset or recipient value
 *
 * @param value - The untrusted value
 * @returns The value, or undefined
 */
export const asAssetValue = (value: unknown): string | undefined =>
  typeof value === "string" && ASSET_REGEX.test(value) && isCleanSignedString(value, 128)
    ? value
    : undefined;

/**
 * Validates a finite number
 *
 * @param value - The untrusted value
 * @returns The value, or undefined
 */
export const asFiniteNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/**
 * Validates a non-negative finite number
 *
 * @param value - The untrusted value
 * @returns The value, or undefined
 */
export const asNonNegativeNumber = (value: unknown): number | undefined => {
  const number = asFiniteNumber(value);
  return number !== undefined && number >= 0 ? number : undefined;
};

/**
 * Validates a positive safe integer
 *
 * @param value - The untrusted value
 * @returns The value, or undefined
 */
export const asPositiveInteger = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value > 0 && Number.isSafeInteger(value)
    ? value
    : undefined;

/**
 * Validates a non-negative safe integer
 *
 * @param value - The untrusted value
 * @returns The value, or undefined
 */
export const asNonNegativeInteger = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && Number.isSafeInteger(value)
    ? value
    : undefined;

/**
 * Validates an enum value
 *
 * @param value - The untrusted value
 * @param allowed - The allowed values
 * @returns The value, or undefined
 */
export const asEnum = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined =>
  typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : undefined;

/**
 * Validates an https URL
 *
 * @param value - The untrusted value
 * @param requireHttps - When true, only https URLs are accepted
 * @returns The URL, or undefined
 */
export const asUrl = (value: unknown, requireHttps: boolean): string | undefined => {
  if (typeof value !== "string" || value.length === 0 || value.length > VALID8_MAX_URL_CHARS) {
    return undefined;
  }
  if (UNSAFE_CHAR_REGEX.test(value)) {
    return undefined;
  }
  if (sanitizeOnchainMetadata(value, VALID8_MAX_URL_CHARS) !== value) {
    return undefined;
  }
  try {
    const parsed = new URL(value);
    if (requireHttps && parsed.protocol !== "https:") {
      return undefined;
    }
    return value;
  } catch {
    return undefined;
  }
};

/**
 * Validates a hostname with an optional port
 *
 * @param value - The untrusted value
 * @returns The value, or undefined
 */
export const asHost = (value: unknown): string | undefined => {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > VALID8_MAX_HOST_CHARS ||
    !HOST_REGEX.test(value)
  ) {
    return undefined;
  }
  return sanitizeOnchainMetadata(value, VALID8_MAX_HOST_CHARS) === value ? value : undefined;
};

/**
 * Validates a timestamp as an ISO string or a finite Unix number
 *
 * @param value - The untrusted value
 * @returns The value, or undefined
 */
export const asTimestamp = (value: unknown): string | number | undefined => {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value !== "string" || value.length > 64 || !ISO_TIMESTAMP_REGEX.test(value)) {
    return undefined;
  }
  return Number.isFinite(Date.parse(value)) ? value : undefined;
};

/**
 * Validates a strict unpadded base64url string
 *
 * @param value - The untrusted value
 * @param chars - The required character count
 * @param bytes - The required decoded byte count
 * @returns The decoded bytes, or null
 */
export const decodeBase64UrlStrict = (
  value: unknown,
  chars: number,
  bytes: number,
): Buffer | null => {
  if (typeof value !== "string") {
    return null;
  }
  const pattern = chars === 43 ? BASE64URL_43_REGEX : chars === 86 ? BASE64URL_86_REGEX : null;
  if (!pattern || !pattern.test(value)) {
    return null;
  }
  try {
    const raw = Buffer.from(value, "base64url");
    if (raw.length !== bytes) {
      return null;
    }
    if (raw.toString("base64url") !== value) {
      return null;
    }
    return raw;
  } catch {
    return null;
  }
};

/**
 * Passes through a value only when it is null or valid
 *
 * @param value - The untrusted value
 * @param validate - The validator for non-null values
 * @returns The validated value, null, or undefined
 */
export const nullableField = <T>(
  value: unknown,
  validate: (input: unknown) => T | undefined,
): T | null | undefined => {
  if (value === null) {
    return null;
  }
  return validate(value);
};

/**
 * Cleans a free-text label with the shared sanitizer
 *
 * @param value - The untrusted label
 * @returns The cleaned label, or undefined
 */
export const asLabel = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const cleaned = sanitizeOnchainMetadata(value, VALID8_MAX_LABEL_CHARS);
  return cleaned.length > 0 ? cleaned : undefined;
};

/**
 * Maximum length for a cleaned signed string
 */
export const SIGNED_STRING_MAX_CHARS = VALID8_MAX_STRING_CHARS;
