import {
  SAFETOCALL_MAX_LIST_ITEMS,
  SAFETOCALL_MAX_OPERATIONS,
  SAFETOCALL_MAX_REASON_LENGTH,
  SAFETOCALL_MAX_TEXT_LENGTH,
} from "./constants";
import {
  address,
  bool,
  count,
  FieldReader,
  FieldSpec,
  hash,
  identifier,
  list,
  matching,
  number,
  object,
  text,
  time,
} from "./sanitize";

// The allowlist of the action output. Every key of the API answer that is not named here is left out
// and counted. Keep in step with answer_fields.py of the Python provider.

const label = text(100);
const note = text(SAFETOCALL_MAX_TEXT_LENGTH);

/**
 * Describes who holds a control right (owner, proxy admin, ...), followed for a few levels.
 *
 * @param depth - Levels left to follow
 * @returns The reader
 */
function controller(depth: number): FieldReader {
  const spec: FieldSpec = {
    address,
    kind: label,
    note,
    threshold: count,
    owners_count: count,
    delay_seconds: count,
    min_delay_seconds: count,
    via: list(address, 10),
  };
  if (depth > 0) {
    spec.owner = controller(depth - 1);
    spec.admin = controller(depth - 1);
  }
  return object(spec);
}

const codeEvent = object({
  event: label,
  kind: label,
  block: count,
  time,
  tx: hash,
  new_implementation: address,
  creator: address,
  factory: address,
  reason: note,
});

const sourceCode = object({ verified: bool, name: label });

const queuedCall = object({
  timelock: address,
  timelock_kind: label,
  operation_id: matching(/^(?:0x[0-9a-fA-F]{1,64}|\d{1,78})$/),
  call: text(150),
  target: address,
  change_class: label,
  changes_this_contract: bool,
  eta: time,
  eta_in_hours: number,
  eta_passed: bool,
  live_status: label,
  status_at_radar_run: label,
  scheduled_tx: hash,
  scheduled_time: time,
});

const simulatedTrade = object({
  ok: bool,
  sell_tax_pct: number,
  transfer_tax_pct: number,
  round_trip_loss_pct: number,
  reason: note,
});

const determined = object({ determined: bool, reason: note });
const functionNames = list(text(80), 10);

const token = object({
  is_erc20: bool,
  symbol: text(50),
  name: text(50),
  decimals: count,
  owner: address,
  ownership_renounced: bool,
  owner_powers: object({
    found: object({
      mint: functionNames,
      blacklist: functionNames,
      pause: functionNames,
      drain: functionNames,
      fee: functionNames,
      limits: functionNames,
      trading: functionNames,
      external_hook: functionNames,
      upgrade: functionNames,
    }),
    note,
  }),
  token_age_hours: number,
  checks_passed: bool,
  checks_not_passed: list(note, SAFETOCALL_MAX_LIST_ITEMS),
  liquidity_unlocked_large_pool: bool,
  lp: determined,
  lp_owner: determined,
  simulation: object({
    ran: bool,
    reason: note,
    buy_ok: bool,
    buy_tax_pct: number,
    sell_next_block: simulatedTrade,
    sell_after_1h: simulatedTrade,
    sell_after_7d: simulatedTrade,
    sell_other_coinbase_gasprice: simulatedTrade,
    transfer_to_fresh_wallet: simulatedTrade,
  }),
});

const unknownObject = object({ field: label, reason: note });

/**
 * Reads one entry of `unknowns`: `{field, reason}`, or only a text. An entry without any readable
 * text is left out (and counted by the list).
 *
 * @param raw - The untrusted entry
 * @param omitted - Counts to update
 * @returns The entry, or null
 */
const unknownEntry: FieldReader = (raw, omitted) => {
  const entry = (
    typeof raw === "string"
      ? { field: null, reason: note(raw, omitted) }
      : unknownObject(raw, omitted)
  ) as { field?: string | null; reason?: string | null } | null;
  return entry?.field || entry?.reason ? entry : null;
};

export const REASON_FIELD = text(SAFETOCALL_MAX_REASON_LENGTH);
export const NOT_CHECKED_FIELD = list(note, SAFETOCALL_MAX_LIST_ITEMS);

/**
 * All answer fields except verdict, complete and evidence, which formatAnswer handles itself.
 */
export const ANSWER_FIELDS: FieldSpec = {
  reason: REASON_FIELD,
  caution_kind: label,
  not_checked: NOT_CHECKED_FIELD,
  unknowns: list(unknownEntry, SAFETOCALL_MAX_LIST_ITEMS),
  verdict_signals: list(note, SAFETOCALL_MAX_LIST_ITEMS),
  flags: object({
    is_contract: bool,
    unverified_source: bool,
    upgraded_last_7d: bool,
    admin_is_eoa: bool,
    change_pending_48h: bool,
    change_pending_any: bool,
    watched_read_changed_last_7d: bool,
  }),
  pending_changes: object({
    radar_covers_chain: bool,
    coverage_note: text(500),
    queue_scan_covers_this_contract: bool,
    operations: list(queuedCall, SAFETOCALL_MAX_OPERATIONS),
    other_queued_calls_to_this_address: list(queuedCall, SAFETOCALL_MAX_OPERATIONS),
  }),
  token,
  checked_at_block: count,
  generated_at: time,
  cache: object({ hit: bool, age_seconds: number, chain_data_as_of: time }),
  account: object({ type: label, code_size_bytes: count, code_hash: hash }),
  proxy: object({
    is_proxy: bool,
    pattern: label,
    implementation: address,
    beacon: address,
    admin_slot_value: address,
  }),
  control: object({
    owner: controller(2),
    owner_reason: note,
    proxy_admin: controller(2),
    upgrade_authority_note: note,
    authority_leaves: list(controller(0), 20),
  }),
  code_history: object({
    last_upgrade_event: codeEvent,
    creation: codeEvent,
    last_code_change: codeEvent,
    event_coverage: object({ full_history: bool }),
    code_age_days: number,
    code_newer_than_window: bool,
    code_changed_last_24h: bool,
    upgraded_last_7d: bool,
  }),
  source_verification: object({ address: sourceCode, implementation: sourceCode }),
  untrusted_text_flags: list(object({ field: label, kind: label }), 10),
  schema: identifier,
  method_version: identifier,
  billing: object({ tier: identifier }),
  signature: object({
    scheme: label,
    signer: address,
    message: text(1000),
    signature: matching(/^0x[0-9a-fA-F]{130}$/),
    verify: text(200),
  }),
};
