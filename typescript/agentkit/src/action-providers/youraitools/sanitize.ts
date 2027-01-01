import { sanitizeOnchainMetadata } from "../../utils";

const SHORT_TEXT = 120;
const MEDIUM_TEXT = 400;
const LONG_TEXT = 800;
const MARKDOWN_TEXT = 8_000;
const MAX_ARRAY_ITEMS = 12;

// Same unsafe Unicode categories as sanitizeOnchainMetadata, but keep tab/LF/CR so Markdown stays readable.
const UNSAFE_UNICODE_KEEP_BREAKS_REGEX = /\p{Cc}|\p{Cf}|\p{Co}|\p{Cs}/gu;

/**
 * Sanitize a short untrusted string with {@link sanitizeOnchainMetadata}.
 *
 * @param value - Raw upstream value
 * @param maxLength - Maximum length after sanitizing
 * @returns The sanitized string, or undefined when the value is not a string
 */
function shortText(value: unknown, maxLength = SHORT_TEXT): string | undefined {
  return typeof value === "string" ? sanitizeOnchainMetadata(value, maxLength) : undefined;
}

/**
 * Sanitize longer untrusted text while preserving line breaks.
 *
 * @param value - Raw upstream value
 * @param maxLength - Maximum length after sanitizing
 * @returns The sanitized string, or undefined when the value is not a string
 */
function longText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  return value
    .replace(UNSAFE_UNICODE_KEEP_BREAKS_REGEX, char =>
      char === "\n" || char === "\t" || char === "\r" ? char : "",
    )
    .trim()
    .slice(0, maxLength);
}

/**
 * Keep a finite number from upstream output.
 *
 * @param value - Raw upstream value
 * @returns The number, or undefined
 */
function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Keep a boolean from upstream output.
 *
 * @param value - Raw upstream value
 * @returns The boolean, or undefined
 */
function flag(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/**
 * Copy defined fields into a result object.
 *
 * @param entries - Candidate fields
 * @returns Object containing only defined values
 */
function compact(entries: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined));
}

/**
 * Sanitize an array of untrusted strings.
 *
 * @param value - Raw upstream value
 * @param maxLength - Maximum length of each string
 * @returns Sanitized strings, or undefined
 */
function stringList(value: unknown, maxLength = SHORT_TEXT): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value
    .slice(0, MAX_ARRAY_ITEMS)
    .map(item => shortText(item, maxLength))
    .filter((item): item is string => item !== undefined);
}

/**
 * Sanitize PayGuard match objects.
 *
 * @param value - Raw matches array
 * @returns Allowlisted matches
 */
function payguardMatches(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.slice(0, MAX_ARRAY_ITEMS).flatMap(item => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const match = item as Record<string, unknown>;
    return [
      compact({
        entity: shortText(match.entity, MEDIUM_TEXT),
        entity_type: shortText(match.entity_type),
        sdn_uid: finiteNumber(match.sdn_uid),
        programs: stringList(match.programs),
        list_date: shortText(match.list_date),
        listed_currency: shortText(match.listed_currency),
        listed_as: shortText(match.listed_as, MEDIUM_TEXT),
      }),
    ];
  });
}

/**
 * Sanitize TokenVerdict reason objects.
 *
 * @param value - Raw reasons array
 * @returns Allowlisted reasons
 */
function tokenReasons(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.slice(0, MAX_ARRAY_ITEMS).flatMap(item => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const reason = item as Record<string, unknown>;
    return [
      compact({
        severity: shortText(reason.severity),
        code: shortText(reason.code),
        text: shortText(reason.text, LONG_TEXT),
      }),
    ];
  });
}

/**
 * Sanitize ToolPick ranking rows.
 *
 * @param value - Raw results array
 * @returns Allowlisted ranking rows
 */
function toolpickResults(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.slice(0, MAX_ARRAY_ITEMS).flatMap(item => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const row = item as Record<string, unknown>;
    return [
      compact({
        rank: finiteNumber(row.rank),
        service: shortText(row.service, MEDIUM_TEXT),
        host: shortText(row.host),
        resource: shortText(row.resource, MEDIUM_TEXT),
        method: shortText(row.method),
        description: shortText(row.description, LONG_TEXT),
        price_usd: finiteNumber(row.price_usd),
        networks: stringList(row.networks),
        calls_30d: finiteNumber(row.calls_30d),
        payers_30d: finiteNumber(row.payers_30d),
        repeat_buyers: flag(row.repeat_buyers),
        last_called_at: shortText(row.last_called_at),
        indexed_on: stringList(row.indexed_on),
        relevance: finiteNumber(row.relevance),
        score: finiteNumber(row.score),
      }),
    ];
  });
}

/**
 * Sanitize InjectScan finding objects. Finding text is attacker-controlled.
 *
 * @param value - Raw findings array
 * @returns Allowlisted findings
 */
function injectFindings(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.slice(0, MAX_ARRAY_ITEMS).flatMap(item => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const finding = item as Record<string, unknown>;
    return [
      compact({
        category: shortText(finding.category),
        severity: shortText(finding.severity),
        rule: shortText(finding.rule),
        start: finiteNumber(finding.start),
        end: finiteNumber(finding.end),
        text: shortText(finding.text, MEDIUM_TEXT),
        snippet: shortText(finding.snippet, MEDIUM_TEXT),
      }),
    ];
  });
}

/**
 * Allowlist and sanitize a successful YourAITools JSON body for one action.
 *
 * Unknown fields are dropped. Untrusted strings are sanitized before they enter agent context.
 *
 * @param tool - Action name
 * @param body - Parsed upstream JSON
 * @returns Sanitized result object
 */
export function sanitizeToolResult(tool: string, body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "invalid_upstream_body" };
  }
  const record = body as Record<string, unknown>;

  if (tool === "payguard_screen_address") {
    const chain =
      record.chain && typeof record.chain === "object"
        ? (record.chain as Record<string, unknown>)
        : undefined;
    return compact({
      input: shortText(record.input, MEDIUM_TEXT),
      address: shortText(record.address, MEDIUM_TEXT),
      sanctioned: flag(record.sanctioned),
      match_count: finiteNumber(record.match_count),
      matches: payguardMatches(record.matches),
      chain: chain
        ? compact({
            format: shortText(chain.format),
            guess: shortText(chain.guess),
            candidates: stringList(chain.candidates),
            checksum: shortText(chain.checksum),
            checksum_valid: flag(chain.checksum_valid),
            checksum_address: shortText(chain.checksum_address, MEDIUM_TEXT),
          })
        : undefined,
      source: shortText(record.source, MEDIUM_TEXT),
      source_url: shortText(record.source_url, MEDIUM_TEXT),
      list_updated_at: shortText(record.list_updated_at),
      list_age_days: finiteNumber(record.list_age_days),
      sdn_address_count: finiteNumber(record.sdn_address_count),
      match_type: shortText(record.match_type, MEDIUM_TEXT),
      disclaimer: shortText(record.disclaimer, LONG_TEXT),
      engine: shortText(record.engine),
    });
  }

  if (tool === "tokenverdict_check_token") {
    const key =
      record.key && typeof record.key === "object"
        ? (record.key as Record<string, unknown>)
        : undefined;
    return compact({
      token: shortText(record.token, MEDIUM_TEXT),
      chain: shortText(record.chain),
      name: shortText(record.name),
      symbol: shortText(record.symbol),
      verdict: shortText(record.verdict),
      score: finiteNumber(record.score),
      confidence: shortText(record.confidence),
      reasons: tokenReasons(record.reasons),
      key: key
        ? compact({
            sellable: flag(key.sellable),
            buy_tax_pct: finiteNumber(key.buy_tax_pct),
            sell_tax_pct: finiteNumber(key.sell_tax_pct),
            owner_renounced: flag(key.owner_renounced),
            upgradeable: flag(key.upgradeable),
            verified: flag(key.verified),
            liquidity_usd: finiteNumber(key.liquidity_usd),
            top10_pct: finiteNumber(key.top10_pct),
            age_days: finiteNumber(key.age_days),
          })
        : undefined,
      tier: shortText(record.tier),
    });
  }

  if (tool === "smartperps_smart_money") {
    const cohort =
      record.cohort && typeof record.cohort === "object"
        ? (record.cohort as Record<string, unknown>)
        : undefined;
    return compact({
      symbol: shortText(record.symbol),
      bias: shortText(record.bias),
      bias_note: shortText(record.bias_note, LONG_TEXT),
      traders_long: finiteNumber(record.traders_long),
      traders_short: finiteNumber(record.traders_short),
      long_notional_usd: finiteNumber(record.long_notional_usd),
      short_notional_usd: finiteNumber(record.short_notional_usd),
      net_notional_usd: finiteNumber(record.net_notional_usd),
      long_share_notional_pct: finiteNumber(record.long_share_notional_pct),
      long_share_traders_pct: finiteNumber(record.long_share_traders_pct),
      mark_price: finiteNumber(record.mark_price),
      flow_1h_net_usd: finiteNumber(record.flow_1h_net_usd),
      flow_24h_net_usd: finiteNumber(record.flow_24h_net_usd),
      snapshot_at: shortText(record.snapshot_at),
      snapshot_age_s: finiteNumber(record.snapshot_age_s),
      cohort: cohort
        ? compact({
            size: finiteNumber(cohort.size),
            covered: finiteNumber(cohort.covered),
            coverage_pct: finiteNumber(cohort.coverage_pct),
            cohort_refreshed_at: shortText(cohort.cohort_refreshed_at),
          })
        : undefined,
      confidence: shortText(record.confidence),
      sources_failed: stringList(record.sources_failed),
      checked_at: shortText(record.checked_at),
      tier: shortText(record.tier),
      disclaimer: shortText(record.disclaimer, LONG_TEXT),
    });
  }

  if (tool === "toolpick_find_paid_api") {
    return compact({
      need: shortText(record.need, MEDIUM_TEXT),
      matches: finiteNumber(record.matches),
      hosts: finiteNumber(record.hosts),
      results: toolpickResults(record.results),
      confidence: shortText(record.confidence),
      sources_failed: stringList(record.sources_failed),
      checked_at: shortText(record.checked_at),
      tier: shortText(record.tier),
      disclaimer: shortText(record.disclaimer, LONG_TEXT),
    });
  }

  if (tool === "webread_read_url") {
    return compact({
      url: shortText(record.url, MEDIUM_TEXT),
      finalUrl: shortText(record.finalUrl, MEDIUM_TEXT),
      status: finiteNumber(record.status),
      contentType: shortText(record.contentType),
      title: shortText(record.title, MEDIUM_TEXT),
      description: shortText(record.description, LONG_TEXT),
      lang: shortText(record.lang),
      canonical: shortText(record.canonical, MEDIUM_TEXT),
      markdown: longText(record.markdown, MARKDOWN_TEXT),
      chars: finiteNumber(record.chars),
      wordCount: finiteNumber(record.wordCount),
      links: finiteNumber(record.links),
      truncated: flag(record.truncated),
      sourceBytes: finiteNumber(record.sourceBytes),
      redirects: finiteNumber(record.redirects),
      fetchMs: finiteNumber(record.fetchMs),
      robots: shortText(record.robots),
      fetchedAt: shortText(record.fetchedAt),
    });
  }

  if (tool === "injectscan_scan_text") {
    const hidden =
      record.hidden && typeof record.hidden === "object"
        ? (record.hidden as Record<string, unknown>)
        : undefined;
    return compact({
      input: shortText(record.input),
      risk_score: finiteNumber(record.risk_score),
      verdict: shortText(record.verdict),
      flagged: flag(record.flagged),
      categories: stringList(record.categories),
      findings: injectFindings(record.findings),
      hidden: hidden
        ? compact({
            zero_width: finiteNumber(hidden.zero_width),
            bom_soft_hyphen: finiteNumber(hidden.bom_soft_hyphen),
            bidi_controls: finiteNumber(hidden.bidi_controls),
            unicode_tags: finiteNumber(hidden.unicode_tags),
            homoglyph_words: finiteNumber(hidden.homoglyph_words),
          })
        : undefined,
      decoded: stringList(record.decoded, MEDIUM_TEXT),
      chars_scanned: finiteNumber(record.chars_scanned),
      truncated: flag(record.truncated),
      ruleset: shortText(record.ruleset),
      ms: finiteNumber(record.ms),
    });
  }

  return { error: "unknown_tool" };
}

/**
 * Sanitize an upstream error message before it is returned to the agent.
 *
 * @param value - Raw error text
 * @returns Sanitized error text
 */
export function sanitizeErrorMessage(value: string): string {
  return sanitizeOnchainMetadata(value, 300);
}
