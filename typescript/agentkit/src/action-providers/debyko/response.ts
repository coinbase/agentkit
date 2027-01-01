import { sanitizeOnchainMetadata } from "../../utils";

/** Largest response body read from DEBYKO. Reading stops here and nothing of the body is returned. */
export const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

/** Size of the result handed to the model, in characters. Lists stop growing once it is reached. */
export const MAX_RESULT_CHARS = 50_000;

/** How many cut lists are named one by one in the result. */
const MAX_CUTS_LISTED = 10;

/** How many entries an object with names as keys may have. */
const MAX_MAP_ENTRIES = 200;

/** A code, a venue, a status, a reason or an instant: one token, so it cannot hold a sentence. */
const TOKEN = /^[\w.:+/%-]{1,100}$/;

/**
 * Documented fields that are always left out, so leaving them out is not reported: the query echoed as a
 * tree, the page cursor and the retry body (no action takes them), and the hash of the uncut list.
 */
const NEVER_RETURNED = new Set(["json", "next_cursor", "retry_with", "items_sha256"]);

type Shape =
  | { kind: "token" }
  | { kind: "text"; max: number }
  | { kind: "list"; item: Shape }
  | { kind: "map"; item: Shape }
  | { kind: "object"; fields: Record<string, Shape> }
  | { kind: "either"; scalar: Shape; nested: Shape };

const token: Shape = { kind: "token" };
const name: Shape = { kind: "text", max: 64 };
const sentence: Shape = { kind: "text", max: 1000 };
const list = (item: Shape): Shape => ({ kind: "list", item });
const map = (item: Shape): Shape => ({ kind: "map", item });
const object = (fields: Record<string, Shape>): Shape => ({ kind: "object", fields });
const either = (scalar: Shape, nested: Shape): Shape => ({ kind: "either", scalar, nested });
const tokens = (...names: string[]): Record<string, Shape> =>
  Object.fromEntries(names.map(field => [field, token]));

/** When a reading was made, how old it is, and whether it may be used. */
const reading = tokens(
  "status",
  "reason",
  "venue_ts",
  "received_at",
  "age_ms",
  "venue_age_ms",
  "opens_at",
  "valid_until",
  "horizon_source",
  "anchor",
  "gap_cause",
  "carried",
);

const sides = object({ bid: name, ask: name });

const bands = {
  bands: map(
    object({
      ...tokens("bid_levels", "ask_levels", "bid_reason", "ask_reason"),
      bid_qty: name,
      bid_value: name,
      ask_qty: name,
      ask_value: name,
    }),
  ),
  bands_reason: token,
};

const liquidity = object({
  reference: token,
  ...reading,
  ...bands,
  coverage_bps: sides,
  levels_received: sides,
  units: object({ qty: name, value: name }),
  withheld: object(bands),
});

const layerValues = {
  values: map(either(name, liquidity)),
  units: map(name),
  reasons: map(token),
};

const listing = {
  instrument: name,
  venue: token,
  venue_symbol: name,
  quote: name,
  reason: token,
  kind: token,
  identity_basis: token,
  identity_corrected_at: token,
};

const row = object({
  bucket_end: token,
  at: token,
  ...reading,
  instrument: name,
  base: name,
  quote: name,
  multiplier: name,
  identity_basis: token,
  identity_corrected_at: token,
  ...layerValues,
  withheld: object(layerValues),
});

const point = list(name);

const historyLayer = object({
  ...tokens("status", "reason", "gap_cause", "retention_from", "n"),
  units: map(name),
  reasons: map(token),
  fields: map(object({ n: token, min: point, max: point, first: point, last: point })),
  rows: list(row),
  liquidity_rows: list(row),
  gaps: list(object(tokens("from", "to", "reason", "gap_cause"))),
});

const screenFields: Record<string, Shape> = {
  value: name,
  unit: name,
  venue: token,
  instrument: name,
  ...tokens("layer", "price_type", "timeframe", "bars", "candle_end", "sample_end"),
  ...tokens("window_start", "window_end", "band", "reference", "levels", "derived", "as_of"),
  ...reading,
  from: either(
    token,
    list(object({ venue: token, value: name, ...tokens("received_at", "age_ms", "status") })),
  ),
  withheld: name,
};
const screenValues = map(object(screenFields));
screenFields.atoms = screenValues;

const common = {
  ...tokens("evaluated_at", "served_at", "receipt_id", "normalisation_version", "settled"),
  ...tokens("listings_as_of", "capabilities_as_of"),
  units: token,
  freshness: map(token),
  resolved_from: map(name),
  warnings: list(object({ code: token, message: sentence, assets: list(name), path: name })),
  trial: object(tokens("plan", "until", "layer", "asked_days", "cap", "limit")),
};

const snapshots = object({
  ...common,
  items: list(
    object({
      ...listing,
      layers: map(object({ ...reading, ...layerValues, withheld: object(layerValues) })),
    }),
  ),
  missing: list(object({ instrument: name, venue: token, reason: token })),
});

const screen = object({
  ...common,
  ...tokens("dql", "as_of", "timeframe"),
  query: object({ string: sentence }),
  page: object(tokens("limit", "returned")),
  instruments: list(
    object({
      instrument: name,
      result: token,
      values: screenValues,
      scopes: map(
        object({
          ...tokens("venues_listed", "venues_in_scope"),
          excluded: list(object({ venue: token, symbol: name, reason: token, layer: token })),
        }),
      ),
      venues: list(
        object({
          venue: token,
          symbol: name,
          quote: name,
          identity_basis: token,
          identity_corrected_at: token,
          values: screenValues,
        }),
      ),
    }),
  ),
});

const history = object({
  ...common,
  ...tokens("mode", "interval", "from", "to"),
  field_units: map(name),
  items: list(object({ ...listing, layers: map(historyLayer) })),
});

const failure = object({
  error: sentence,
  errors: list(
    object({
      code: token,
      message: sentence,
      hint: sentence,
      next: sentence,
      path: name,
      position: object(tokens("line", "column", "offset", "length")),
      earliest_from: token,
    }),
  ),
});

const settlement = object(
  tokens("success", "transaction", "network", "payer", "amount", "errorReason"),
);

/** The fields each endpoint may return to the model. Anything else is left out. */
const SHAPES = {
  "/v2/snapshots": snapshots,
  "/v2/screen": screen,
  "/v2/snapshots/history": history,
};

export type DebykoPath = keyof typeof SHAPES;

interface Report {
  size: number;
  cuts: { list: string; returned: number; total: number }[];
  shortened: number;
  omitted: number;
}

/**
 * Turns a DEBYKO response into the text the model reads.
 *
 * The body is read up to MAX_RESPONSE_BYTES, copied field by field from an allowlist, and every string
 * is sanitized. A list that does not fit in MAX_RESULT_CHARS is cut between entries, so each value that
 * is returned keeps its venue, time, age, status and reason. What was cut or left out is said first,
 * under `notes`.
 *
 * @param path - The endpoint that answered.
 * @param response - The HTTP response.
 * @returns The result as JSON.
 */
export async function readResponse(path: DebykoPath, response: Response): Promise<string> {
  const text = await readCapped(response);
  if (text === null) {
    return problem(
      response.status,
      `The response is larger than ${MAX_RESPONSE_BYTES} bytes and was not read. Ask for fewer listings, fewer layers or a shorter window.`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return problem(response.status, "The response is not JSON and was left out.");
  }

  const report: Report = { size: 0, cuts: [], shortened: 0, omitted: 0 };
  const result = pick(parsed, response.ok ? SHAPES[path] : failure, "", report);
  if (result === undefined || (!response.ok && Object.keys(result as object).length === 0)) {
    return problem(response.status, "The response has none of the expected fields.");
  }

  const notes = describe(report);
  const body = notes ? { notes, ...(result as object) } : result;
  const header =
    response.headers.get("payment-response") ?? response.headers.get("x-payment-response");
  const output = JSON.stringify(
    response.ok && header ? { result: body, paymentResponse: readSettlement(header) } : body,
  );
  // Lists are cut above. This is for a response whose size is not in its lists.
  return output.length <= 2 * MAX_RESULT_CHARS
    ? output
    : problem(response.status, "The response is too large to return. Ask for less.");
}

/**
 * Reads a body, and stops as soon as it is larger than MAX_RESPONSE_BYTES.
 *
 * @param response - The HTTP response.
 * @returns The text, or null when the body is too large.
 */
async function readCapped(response: Response): Promise<string | null> {
  if (Number(response.headers.get("content-length") ?? 0) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    return null;
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

/**
 * Copies the allowed part of one JSON value.
 *
 * @param input - The value as it was received.
 * @param shape - What is allowed there.
 * @param path - Where the value is, for the report.
 * @param report - Counts what was returned, cut and left out.
 * @returns The copy, or undefined when the value is not what the shape allows.
 */
function pick(input: unknown, shape: Shape, path: string, report: Report): unknown {
  if (shape.kind === "either") {
    const nested = typeof input === "object" && input !== null;
    return pick(input, nested ? shape.nested : shape.scalar, path, report);
  }
  if (input === null) {
    report.size += 4;
    return null;
  }
  if (shape.kind === "token" || shape.kind === "text") return pickScalar(input, shape, report);

  if (shape.kind === "list") {
    if (!Array.isArray(input)) return omit(report);
    const output: unknown[] = [];
    for (const [index, item] of input.entries()) {
      if (report.size >= MAX_RESULT_CHARS) {
        report.cuts.push({ list: path, returned: index, total: input.length });
        break;
      }
      const copy = pick(item, shape.item, `${path}[${index}]`, report);
      if (copy !== undefined) output.push(copy);
    }
    return output;
  }

  if (typeof input !== "object" || Array.isArray(input)) return omit(report);
  const source = input as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  const add = (key: string, value: unknown, item: Shape) => {
    report.size += key.length + 4;
    const copy = pick(value, item, path ? `${path}.${key}` : key, report);
    if (copy !== undefined) output[key] = copy;
  };

  if (shape.kind === "map") {
    const entries = Object.entries(source);
    for (const [key, value] of entries.slice(0, MAX_MAP_ENTRIES)) {
      const clean = sanitizeOnchainMetadata(key, 200);
      if (clean === "" || clean === "__proto__") omit(report);
      else add(clean, value, shape.item);
    }
    if (entries.length > MAX_MAP_ENTRIES) {
      report.cuts.push({ list: path, returned: MAX_MAP_ENTRIES, total: entries.length });
    }
    return output;
  }

  for (const [key, item] of Object.entries(shape.fields)) {
    if (hasOwn(source, key)) add(key, source[key], item);
  }
  report.omitted += Object.keys(source).filter(
    key => !hasOwn(shape.fields, key) && !NEVER_RETURNED.has(key),
  ).length;
  return output;
}

/**
 * Copies a number, a boolean or a sanitized string.
 *
 * @param input - The value as it was received.
 * @param shape - A token, or text with its largest length.
 * @param report - Counts what was returned, cut and left out.
 * @returns The value, or undefined when it is not allowed.
 */
function pickScalar(
  input: unknown,
  shape: Extract<Shape, { kind: "token" | "text" }>,
  report: Report,
): unknown {
  if (typeof input === "number" || typeof input === "boolean") {
    report.size += String(input).length;
    return input;
  }
  if (typeof input !== "string") return omit(report);
  if (shape.kind === "token") {
    if (!TOKEN.test(input)) return omit(report);
    report.size += input.length + 2;
    return input;
  }
  const full = sanitizeOnchainMetadata(input.replace(/\s+/g, " "), input.length);
  const output = full.slice(0, shape.max);
  if (output.length < full.length) report.shortened += 1;
  report.size += output.length + 2;
  return output;
}

/**
 * Reports whether an object has the key itself, not through its prototype.
 *
 * @param target - The object.
 * @param key - The key.
 * @returns True when the key is the object's own.
 */
function hasOwn(target: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

/**
 * Counts a value that is left out.
 *
 * @param report - The report to add to.
 * @returns Undefined, which leaves the field out of the result.
 */
function omit(report: Report): undefined {
  report.omitted += 1;
  return undefined;
}

/**
 * Says what was cut or left out.
 *
 * @param report - What was counted while copying.
 * @returns The notes, or undefined when the result is complete.
 */
function describe(report: Report): Record<string, unknown> | undefined {
  const notes: Record<string, unknown> = {};
  if (report.cuts.length > 0) {
    notes.truncated =
      "This result is incomplete: it was cut to fit. Ask for fewer listings, fewer layers or a shorter window to read the rest.";
    notes.cut = report.cuts.slice(0, MAX_CUTS_LISTED);
    if (report.cuts.length > MAX_CUTS_LISTED) {
      notes.more_cuts = report.cuts.length - MAX_CUTS_LISTED;
    }
  }
  if (report.shortened > 0) notes.shortened_texts = report.shortened;
  if (report.omitted > 0) notes.omitted_fields = report.omitted;
  return Object.keys(notes).length > 0 ? notes : undefined;
}

/**
 * Reads the settlement header.
 *
 * @param header - The PAYMENT-RESPONSE header value.
 * @returns The allowed settlement fields, or a note that the header could not be read.
 */
function readSettlement(header: string): unknown {
  const report: Report = { size: 0, cuts: [], shortened: 0, omitted: 0 };
  try {
    const parsed = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    const picked = pick(parsed, settlement, "", report);
    if (picked) return picked;
  } catch {
    // answered below
  }
  return { error: "The settlement header could not be read." };
}

/**
 * A result that carries no data from the response.
 *
 * @param status - The HTTP status.
 * @param message - What happened.
 * @returns The result as JSON.
 */
function problem(status: number, message: string): string {
  return JSON.stringify({ error: message, status });
}
