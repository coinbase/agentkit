import { sanitizeOnchainMetadata } from "../../utils";

/**
 * Counts of what was left out of, or changed in, the server's answer. Shown to the agent as
 * `omitted`, so that a shortened answer never looks complete.
 */
export interface OmittedCounts {
  /** Keys that are not on the allowlist. */
  fields: number;
  /** Values of an unexpected type or format, shown as null. */
  invalid_values: number;
  /** Texts that were cut to their maximum length (they end with "..."). */
  texts_shortened: number;
  /** Texts from which control, bidi, zero-width or similar characters were removed. */
  texts_cleaned: number;
}

/** Reads one untrusted value. Returns null when it is not usable. */
export type FieldReader = (raw: unknown, omitted: OmittedCounts) => unknown;

/** A bounded list. Left-out items are counted in a `<name>_omitted` field next to the list. */
export interface ListField {
  item: FieldReader;
  max: number;
}

/** Allowlist of an object: every key that is not listed is left out and counted. */
export type FieldSpec = Record<string, FieldReader | ListField>;

/**
 * Creates empty counts.
 *
 * @returns The counts
 */
export function newOmittedCounts(): OmittedCounts {
  return { fields: 0, invalid_values: 0, texts_shortened: 0, texts_cleaned: 0 };
}

/**
 * Checks for a plain JSON object.
 *
 * @param value - The value
 * @returns True for an object that is not null and not an array
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Checks whether an object has a key of its own.
 *
 * @param value - The object
 * @param key - The key
 * @returns True for an own key
 */
export function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/**
 * Cleans an untrusted text with sanitizeOnchainMetadata and cuts it (by code point) to maxLength.
 *
 * @param value - The untrusted text
 * @param maxLength - Maximum length; a cut text ends with "..."
 * @param omitted - Counts to update
 * @returns The cleaned text, or null when nothing readable is left
 */
export function cleanText(
  value: string,
  maxLength: number,
  omitted: OmittedCounts = newOmittedCounts(),
): string | null {
  const cleaned = sanitizeOnchainMetadata(value, value.length);
  if (cleaned !== value) {
    omitted.texts_cleaned += 1;
  }
  const characters = Array.from(cleaned);
  if (characters.length > maxLength) {
    omitted.texts_shortened += 1;
    return `${characters.slice(0, maxLength - 3).join("")}...`;
  }
  return cleaned || null;
}

/**
 * Builds a reader that accepts only values for which the check is true.
 *
 * @param check - The type or format check
 * @returns The reader
 */
function checked(check: (raw: unknown) => boolean): FieldReader {
  return (raw, omitted) => {
    if (check(raw)) {
      return raw;
    }
    omitted.invalid_values += 1;
    return null;
  };
}

/**
 * Builds a reader for strings in a fixed format (not cleaned: they match or are left out).
 *
 * @param pattern - The full-match pattern
 * @returns The reader
 */
export const matching = (pattern: RegExp): FieldReader =>
  checked(raw => typeof raw === "string" && pattern.test(raw));

/**
 * Builds a reader for free text.
 *
 * @param maxLength - Maximum length
 * @returns The reader
 */
export const text =
  (maxLength: number): FieldReader =>
  (raw, omitted) => {
    const cleaned = typeof raw === "string" ? cleanText(raw, maxLength, omitted) : null;
    if (cleaned === null) {
      omitted.invalid_values += 1;
    }
    return cleaned;
  };

export const bool = checked(raw => typeof raw === "boolean");
export const number = checked(raw => typeof raw === "number" && Number.isFinite(raw));
export const count = checked(raw => Number.isSafeInteger(raw) && (raw as number) >= 0);
export const address = matching(/^0x[0-9a-fA-F]{40}$/);
export const hash = matching(/^0x[0-9a-fA-F]{64}$/);
export const time = matching(/^[0-9][0-9TZ:. +-]{0,39}$/);
export const identifier = matching(/^[A-Za-z0-9][A-Za-z0-9._/:-]{0,63}$/);

/**
 * Describes a bounded list.
 *
 * @param item - Reader of one item; an item it cannot read is left out and counted
 * @param max - Maximum number of items shown
 * @returns The list description
 */
export const list = (item: FieldReader, max: number): ListField => ({ item, max });

/**
 * Reads a list: unreadable items and items over the maximum are left out and counted.
 *
 * @param raw - The untrusted value
 * @param field - The list description
 * @param omitted - Counts to update
 * @returns The items shown and the number left out (1 when the value is not a list at all)
 */
export function readList(
  raw: unknown,
  field: ListField,
  omitted: OmittedCounts,
): { items: unknown[]; left: number } {
  if (!Array.isArray(raw)) {
    omitted.invalid_values += 1;
    return { items: [], left: 1 };
  }
  const items: unknown[] = [];
  for (const entry of raw) {
    if (items.length === field.max) {
      break;
    }
    const item = field.item(entry, omitted);
    if (item !== null) {
      items.push(item);
    }
  }
  return { items, left: raw.length - items.length };
}

/**
 * Builds a reader for an object: only the listed keys are read, null stays null, and every other key
 * is counted. Nesting is bounded by the description itself.
 *
 * @param spec - The allowlist
 * @returns The reader
 */
export const object =
  (spec: FieldSpec): FieldReader =>
  (raw, omitted) => {
    if (!isRecord(raw)) {
      omitted.invalid_values += 1;
      return null;
    }
    const out: Record<string, unknown> = {};
    omitted.fields += Object.keys(raw).filter(key => !hasOwn(spec, key)).length;
    for (const [key, field] of Object.entries(spec)) {
      if (!hasOwn(raw, key)) {
        continue;
      }
      if (raw[key] === null) {
        out[key] = null;
      } else if (typeof field === "function") {
        out[key] = field(raw[key], omitted);
      } else {
        const { items, left } = readList(raw[key], field, omitted);
        out[key] = items;
        if (left > 0) {
          out[`${key}_omitted`] = left;
        }
      }
    }
    return out;
  };
