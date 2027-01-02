import type {
  BorrowQuote,
  LenderPosition,
  Loan,
  Market,
  ProtocolParams,
  RiskReport,
} from "@basedloans/sdk";

import { sanitizeOnchainMetadata } from "../../utils";

/** Longest sentence passed to the model, e.g. a risk explanation or a transaction summary. */
export const MAX_TEXT_LENGTH = 600;

/** Longest JSON response passed to the model. Lists are shortened to fit. */
export const MAX_RESPONSE_LENGTH = 24_000;

const SYMBOL_KEYS = new Set(["symbol", "quoteSymbol"]);

/**
 * Copies only the named fields, so new SDK fields never reach the model by default.
 *
 * @param value - The source object
 * @param keys - The fields to keep
 * @returns A new object with only those fields
 */
function pick<T extends object, K extends keyof T>(value: T, ...keys: K[]): Pick<T, K> {
  return Object.fromEntries(keys.map(key => [key, value[key]])) as Pick<T, K>;
}

/**
 * Sanitizes a sentence that may contain onchain text, such as a token symbol.
 *
 * @param value - The raw text
 * @returns Single-line text without unsafe characters, at most MAX_TEXT_LENGTH long
 */
export function sanitizeText(value: string): string {
  return sanitizeOnchainMetadata(value.replace(/\s+/g, " "), MAX_TEXT_LENGTH);
}

/**
 * Serializes a response for the model: sanitizes every string, converts bigints to strings, and
 * drops items from the end of the longest list until the result fits MAX_RESPONSE_LENGTH.
 *
 * @param fields - Fields that are always returned
 * @param lists - Lists that may be shortened, most important items first
 * @returns JSON, with an "omitted" count for each shortened list
 */
export function toBoundedJson(fields: object, lists: Record<string, unknown[]> = {}): string {
  const kept = { ...lists };
  const omitted: Record<string, number> = {};
  for (;;) {
    const json = JSON.stringify(
      { ...fields, ...kept, ...(Object.keys(omitted).length > 0 && { omitted }) },
      (key, v) => {
        if (typeof v === "bigint") return v.toString();
        if (typeof v !== "string") return v;
        return SYMBOL_KEYS.has(key) ? sanitizeOnchainMetadata(v) : sanitizeText(v);
      },
    );
    if (json.length <= MAX_RESPONSE_LENGTH) return json;

    const [name, items] = Object.entries(kept).reduce<[string, unknown[]]>(
      (longest, entry) => (entry[1].length > longest[1].length ? entry : longest),
      ["", []],
    );
    if (items.length === 0) throw new Error("The response is too large to return.");
    kept[name] = items.slice(0, Math.floor(items.length * 0.9));
    omitted[name] = lists[name].length - kept[name].length;
  }
}

/**
 * Formats protocol parameters.
 *
 * @param params - Parameters from the SDK
 * @returns Bounded JSON
 */
export function formatProtocolParams(params: ProtocolParams): string {
  return toBoundedJson({
    ...pick(
      params,
      "paused",
      "loanFeeBps",
      "minLoanUsdc",
      "minBuybackUsdc",
      "minDepositUsdc",
      "minAssetCapUsdc",
      "maxAssetCapUsdc",
      "maxLenderAssets",
    ),
    terms: params.terms.map(t => pick(t, "name", "durationDays", "buybackCostBps")),
  });
}

/**
 * Formats collateral markets, those with the most USDC available first.
 *
 * @param markets - Markets from the SDK
 * @returns Bounded JSON
 */
export function formatMarkets(markets: Market[]): string {
  return toBoundedJson(
    {},
    {
      markets: [...markets]
        .sort((a, b) => Number(b.availableToBorrowUsdc) - Number(a.availableToBorrowUsdc))
        .map(m =>
          pick(
            m,
            "asset",
            "symbol",
            "active",
            "priceUsd",
            "maxLtvBps",
            "availableToBorrowUsdc",
            "pricingType",
          ),
        ),
    },
  );
}

/**
 * Formats a token's risk report.
 *
 * @param report - Risk report from the SDK
 * @returns Bounded JSON
 */
export function formatRiskReport(report: RiskReport): string {
  return toBoundedJson(
    {
      ...pick(
        report,
        "asset",
        "symbol",
        "pricingType",
        "summary",
        "level",
        "minSources",
        "liveSources",
        "crossCheckActive",
        "maxDeviationBps",
        "availableToBorrowUsdc",
        "activeLoanCapUsdc",
      ),
      flags: report.flags.map(flag => ({ flag, explanation: report.explanations[flag] })),
    },
    {
      sources: report.sources.map(s => pick(s, "kind", "live", "priceUsd", "twapWindowSeconds")),
      pools: report.pools.map(p =>
        pick(
          p,
          "pool",
          "kind",
          "method",
          "quoteSymbol",
          "feeBps",
          "maxReadableHistorySeconds",
          "costToDoublePriceUsd",
          "costToTenXPriceUsd",
          "note",
        ),
      ),
    },
  );
}

/**
 * Formats a loan quote.
 *
 * @param quote - Quote from the SDK
 * @returns Bounded JSON
 */
export function formatQuote(quote: BorrowQuote): string {
  return toBoundedJson(
    {
      ...pick(
        quote,
        "asset",
        "symbol",
        "priceUsd",
        "collateralValueUsd",
        "maxLtvBps",
        "collateralUsed",
        "loanAmountUsdc",
        "feeUsdc",
        "youReceiveUsdc",
        "buybackCostUsdc",
        "estimatedDueDate",
        "availableToBorrowUsdc",
        "partialFill",
        "fullFillLoanAmountUsdc",
        "wouldFail",
      ),
      term: pick(quote.term, "name", "durationDays", "buybackCostBps"),
    },
    { warnings: quote.warnings },
  );
}

/**
 * Formats a borrower's loans, open loans first.
 *
 * @param loans - Loans from the SDK
 * @returns Bounded JSON
 */
export function formatLoans(loans: Loan[]): string {
  const isOpen = (l: Loan) => Number(l.status === "active" || l.status === "partially_repaid");
  return toBoundedJson(
    {},
    {
      loans: [...loans]
        .sort((a, b) => isOpen(b) - isOpen(a))
        .map(l =>
          pick(
            l,
            "loanId",
            "asset",
            "symbol",
            "status",
            "collateralAmount",
            "collateralRemaining",
            "loanAmountUsdc",
            "buybackCostUsdc",
            "buybackRemainingUsdc",
            "dueDate",
            "secondsUntilDue",
          ),
        ),
    },
  );
}

/**
 * Formats a lender's position, loans with something to claim first.
 *
 * @param position - Position from the SDK
 * @returns Bounded JSON
 */
export function formatLenderPosition(position: LenderPosition): string {
  const isClaimable = (l: LenderPosition["loans"][number]) =>
    Number(Number(l.claimableProceedsUsdc) > 0 || Number(l.claimableCollateral) > 0);
  return toBoundedJson(
    pick(position, "depositedUsdc", "inActiveLoansUsdc", "availableToWithdrawUsdc", "autoRedeploy"),
    {
      assets: position.assets.map(a =>
        pick(
          a,
          "asset",
          "symbol",
          "capUsdc",
          "inActiveLoansUsdc",
          "remainingCapUsdc",
          "waitingToLend",
        ),
      ),
      loans: [...position.loans]
        .sort((a, b) => isClaimable(b) - isClaimable(a))
        .map(l =>
          pick(
            l,
            "loanId",
            "asset",
            "symbol",
            "status",
            "fundedUsdc",
            "claimableProceedsUsdc",
            "claimableCollateral",
          ),
        ),
    },
  );
}

const LISTING_MESSAGES = {
  already_active: "This token is already accepted as collateral. No request needed.",
  listed_but_paused:
    "This token is set up, but new loans against it are switched off right now. Open the link to ask the team to turn it back on.",
  not_listed:
    "This token is not accepted yet. Open the link to request it; the Based Loans team reviews every request.",
};

/**
 * Formats a listing check. The token can be any contract, so its symbol is returned only as a
 * sanitized field and never inside a sentence.
 *
 * @param listing - Listing status from the SDK
 * @param listing.token - Token contract address
 * @param listing.symbol - Token symbol, if it could be read
 * @param listing.status - Whether the token is accepted
 * @param listing.url - Link to the listing request form
 * @returns Bounded JSON
 */
export function formatListing(listing: {
  token: string;
  symbol: string | null;
  status: keyof typeof LISTING_MESSAGES;
  url: string;
}): string {
  return toBoundedJson({
    ...pick(listing, "token", "symbol", "status", "url"),
    message: LISTING_MESSAGES[listing.status],
  });
}
