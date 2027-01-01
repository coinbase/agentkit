import { sanitizeOnchainMetadata } from "../../utils";

/**
 * Longest string kept from an upstream response.
 */
export const MAX_UPSTREAM_STRING_LENGTH = 1500;

/**
 * Longest array kept from an upstream response.
 */
export const MAX_UPSTREAM_ARRAY_LENGTH = 25;

/**
 * Deepest nesting copied from an upstream response.
 */
const MAX_DEPTH = 8;

/**
 * Largest number of keys copied from one upstream object.
 */
const MAX_OBJECT_KEYS = 60;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * Allowlist node. A string names a leaf kind. An array holds the spec for array items.
 * An object maps allowed keys to their specs. Keys not listed are dropped.
 */
type Spec = "string" | "number" | "boolean" | "scalar" | "any" | Spec[] | { [key: string]: Spec };

const SAFE_KEY = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * Cleans one upstream string: removes control, zero-width, bidi and private-use
 * characters with AgentKit's `sanitizeOnchainMetadata`, then caps the length.
 *
 * @param value - Untrusted string.
 * @returns The cleaned string.
 */
function cleanString(value: string): string {
  return sanitizeOnchainMetadata(value, MAX_UPSTREAM_STRING_LENGTH);
}

/**
 * Copies a value with no key allowlist, but with cleaned strings and capped
 * arrays, objects and depth. Used only under keys whose shape is open-ended.
 *
 * @param value - Untrusted value.
 * @param depth - Current nesting depth.
 * @returns The cleaned value, or undefined when it cannot be represented.
 */
function cleanAny(value: unknown, depth: number): Json | undefined {
  if (value === null || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "string") {
    return cleanString(value);
  }
  if (depth >= MAX_DEPTH) {
    return undefined;
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_UPSTREAM_ARRAY_LENGTH)
      .map(item => cleanAny(item, depth + 1))
      .filter((item): item is Json => item !== undefined);
  }
  if (typeof value === "object") {
    const out: { [key: string]: Json } = {};
    let count = 0;
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (
        !SAFE_KEY.test(key) ||
        key === "__proto__" ||
        key === "constructor" ||
        key === "prototype"
      ) {
        continue;
      }
      const cleaned = cleanAny(item, depth + 1);
      if (cleaned === undefined) {
        continue;
      }
      out[cleanString(key)] = cleaned;
      count += 1;
      if (count >= MAX_OBJECT_KEYS) {
        break;
      }
    }
    return out;
  }
  return undefined;
}

/**
 * Copies a value according to an allowlist spec.
 *
 * @param value - Untrusted value.
 * @param spec - Allowlist for this position.
 * @param depth - Current nesting depth.
 * @returns The cleaned value, or undefined when the value does not fit the spec.
 */
function applySpec(value: unknown, spec: Spec, depth: number): Json | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (spec === "any") {
    return cleanAny(value, depth);
  }
  if (spec === "string") {
    return typeof value === "string" ? cleanString(value) : undefined;
  }
  if (spec === "number") {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  }
  if (spec === "boolean") {
    return typeof value === "boolean" ? value : undefined;
  }
  if (spec === "scalar") {
    if (value === null || typeof value === "boolean") {
      return value;
    }
    if (typeof value === "number") {
      return Number.isFinite(value) ? value : undefined;
    }
    return typeof value === "string" ? cleanString(value) : undefined;
  }
  if (depth >= MAX_DEPTH) {
    return undefined;
  }
  if (Array.isArray(spec)) {
    if (!Array.isArray(value)) {
      return undefined;
    }
    return value
      .slice(0, MAX_UPSTREAM_ARRAY_LENGTH)
      .map(item => applySpec(item, spec[0], depth + 1))
      .filter((item): item is Json => item !== undefined);
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const out: { [key: string]: Json } = {};
  for (const [key, childSpec] of Object.entries(spec)) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) {
      continue;
    }
    const cleaned = applySpec(record[key], childSpec, depth + 1);
    if (cleaned !== undefined) {
      out[key] = cleaned;
    }
  }
  return out;
}

const PROVENANCE: Spec = {
  schema: "string",
  evidence_only: "boolean",
  statement: "string",
  generated_at: "string",
  data_timestamp: "scalar",
  data_timestamp_basis: "string",
  degraded: "boolean",
  facts: [
    {
      id: "string",
      path: "string",
      fact: "string",
      status: "string",
      source: "string",
      source_url: "string",
      verify_url: "string",
      retrieval: "string",
      retrieved_at: "scalar",
      source_as_of: "scalar",
      limits: ["string"],
    },
  ],
  limits: ["string"],
};

const LIST_MARKS: Spec = [
  {
    list: "string",
    status: "string",
    loaded_at: "scalar",
    last_checked_at: "scalar",
    age_hours: "scalar",
  },
];

/** Fields on a free degraded answer (EU or UK list stale or missing). */
const DEGRADED_FIELDS: { [key: string]: Spec } = {
  degraded: "boolean",
  free_reason: "string",
  all_lists_checked: "boolean",
  lists_checked_now: ["string"],
  lists_not_checked: LIST_MARKS,
  lists_unavailable: LIST_MARKS,
  charged: "boolean",
  payment_requested: "boolean",
  receipt_issued: "boolean",
  degraded_note: "string",
  coverage_warning: "string",
};

const FRESHNESS: Spec = {
  stale: "boolean",
  lists_checked: ["string"],
  datasets: "any",
  policy: "string",
  note: "string",
};

const MATCH: Spec = {
  list: "string",
  source_list: "string",
  entry_id: "string",
  entry_type: "string",
  name: "string",
  name_withheld: "boolean",
  chain: "string",
  label_as_published: "string",
  source_field: "string",
  publisher: "string",
  source_url: "string",
  publish_date: "string",
  loaded_at: "string",
  uid: "scalar",
  currency: "string",
  address: "string",
  score: "number",
};

const SANCTIONS: Spec = {
  screened: "boolean",
  query: "string",
  min_score: "number",
  lists_screened: ["string"],
  match_count: "number",
  match_counts: "any",
  matches: [MATCH],
  lists: "any",
  scope: "string",
  confirm_at: "any",
  lists_unavailable: LIST_MARKS,
};

const DOMAIN: Spec = {
  checked: "boolean",
  domain: "string",
  exists: "boolean",
  registered: "string",
  age_years: "scalar",
  expires: "string",
  registrar: "string",
  registry_status: ["string"],
  rdap_available: "boolean",
  dns: "any",
  mail_auth: "any",
  https: "any",
};

const LEI: Spec = {
  checked: "boolean",
  query: "string",
  country_filter: "scalar",
  total_matches: "number",
  records: "any",
};

const FACTS: Spec = [{ fact: "string", source: "string" }];

const SCREEN_CRYPTO_ADDRESS_FIELDS: { [key: string]: Spec } = {
  notice: "string",
  query: { address: "string" },
  listed: "boolean",
  listed_on: ["string"],
  listed_any_checked_list: "boolean",
  matches: [MATCH],
  eu_uk_matches: [MATCH],
  method: "string",
  coverage: { what: "string", addresses: "number", by_currency: "any" },
  limits: "string",
  limits_all_lists: "string",
  lists: "any",
  lists_checked: "any",
  dataset_source: "string",
  loaded_at: "string",
  source: "string",
  data_freshness: FRESHNESS,
  field_notes: "string",
  provenance: PROVENANCE,
  ...DEGRADED_FIELDS,
};

const COUNTERPARTY_CHECK_FIELDS: { [key: string]: Spec } = {
  query: "any",
  checked_at: "string",
  facts: FACTS,
  sanctions: SANCTIONS,
  wallet: "any",
  lei: LEI,
  domain: DOMAIN,
  vat: "any",
  us_exclusions: "any",
  name_links: "string",
  notice: "string",
  sources: "any",
  limits: "string",
  coverage: "any",
  provenance: PROVENANCE,
  ...DEGRADED_FIELDS,
};

const MERCHANT_CHECK_FIELDS: { [key: string]: Spec } = {
  query: "any",
  checked_at: "string",
  facts: FACTS,
  domain: DOMAIN,
  sanctions: SANCTIONS,
  lei: LEI,
  sec: {
    checked: "boolean",
    matched: "boolean",
    cik: "scalar",
    name: "string",
    tickers: ["string"],
    exchanges: ["string"],
    state_of_incorporation: "string",
    sic_description: "string",
    latest_annual_report: "any",
  },
  name_domain_link: "string",
  notice: "string",
  sources: "any",
  limits: "string",
  provenance: PROVENANCE,
};

const RECEIPT: Spec = {
  v: "number",
  kid: "string",
  endpoint_id: "string",
  ts: "string",
  price: "any",
  rail: "string",
  chain: "string",
  tx_hash: "string",
  invoice_id: "string",
  request_hash: "string",
  response_hash: "string",
  log_seq: "number",
  log_prev: "string",
  pjr: "any",
  sig: "string",
  evidence: {
    service_version: "string",
    data_timestamp: "scalar",
    validation: "string",
    terms_version: "string",
    terms_hash: "string",
    provenance_hash: "scalar",
  },
};

/** Fields kept from an error body (4xx or 5xx before or after payment). */
const ERROR_FIELDS: { [key: string]: Spec } = {
  error: "scalar",
  message: "string",
  details: "string",
  endpoint: "string",
  charged: "boolean",
  payment_requested: "boolean",
  unavailable_lists: LIST_MARKS,
  stale_datasets: "any",
  retry_after_seconds: "number",
  status: "scalar",
};

const ENDPOINT_FIELDS: Record<string, { [key: string]: Spec }> = {
  "/v1/sanctions/address": SCREEN_CRYPTO_ADDRESS_FIELDS,
  "/v1/counterparty-check": COUNTERPARTY_CHECK_FIELDS,
  "/v1/merchant-check": MERCHANT_CHECK_FIELDS,
};

/**
 * Allowlists and cleans a successful endpoint body before it is returned to the agent.
 *
 * Handles both shapes the API uses: the paid body `{ data, receipt }` and the free
 * degraded body, where the result fields are at the top level with `receipt: null`.
 * Unknown fields are dropped, strings are cleaned and capped, and arrays are capped.
 *
 * @param path - Endpoint path, which selects the allowlist.
 * @param body - Parsed upstream body.
 * @returns The cleaned body, or null when the body is not an object.
 */
export function sanitizeEndpointBody(path: string, body: unknown): Json | null {
  if (typeof body === "string") {
    return cleanString(body);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return null;
  }
  const fields = ENDPOINT_FIELDS[path];
  if (!fields) {
    return null;
  }
  const record = body as Record<string, unknown>;
  const wrapped =
    Object.prototype.hasOwnProperty.call(record, "data") &&
    Object.prototype.hasOwnProperty.call(record, "receipt") &&
    record.data !== null &&
    typeof record.data === "object";

  if (wrapped) {
    const out: { [key: string]: Json } = {
      data: applySpec(record.data, fields, 0) ?? {},
    };
    out.receipt = record.receipt === null ? null : (applySpec(record.receipt, RECEIPT, 0) ?? null);
    return out;
  }

  const out = (applySpec(record, fields, 0) ?? {}) as { [key: string]: Json };
  if (Object.prototype.hasOwnProperty.call(record, "receipt")) {
    out.receipt = record.receipt === null ? null : (applySpec(record.receipt, RECEIPT, 0) ?? null);
  }
  return out;
}

/**
 * Allowlists and cleans an error body before it is returned to the agent.
 *
 * @param body - Parsed upstream error body.
 * @returns The cleaned body, a cleaned string, or null.
 */
export function sanitizeErrorBody(body: unknown): Json | null {
  if (typeof body === "string") {
    return cleanString(body);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return null;
  }
  return applySpec(body, ERROR_FIELDS, 0) ?? null;
}
