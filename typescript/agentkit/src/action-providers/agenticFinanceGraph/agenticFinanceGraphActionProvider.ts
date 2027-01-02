import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import {
  CheckAgentSchema,
  CheckPayeeSchema,
  CheckX402PaymentSchema,
  GetAgentEconomyOverviewSchema,
  GetAgentStatementSchema,
} from "./schemas";
import {
  AGENTIC_FINANCE_GRAPH_API_URL,
  BASE_MAINNET,
  DEFAULT_REQUEST_TIMEOUT_MS,
  MAX_AGENT_DETECTIONS,
  MAX_LIST_ENTRIES,
  MAX_PROOF_NODES,
  OVERVIEW_FIGURES,
  SITE_MATCHES,
} from "./constants";
import {
  AddressFacts,
  AgentLookupResponse,
  AgenticFinanceGraphActionProviderConfig,
  CounterpartyResponse,
  DetectionsResponse,
  PlantedResponse,
  SellerResponse,
  StateResponse,
  StatementResponse,
} from "./types";
import {
  cleanAddress,
  cleanBoolean,
  cleanNumber,
  cleanText,
  describeAddressFacts,
  describeUnverified,
  formatUsdcBaseUnits,
  getJson,
  RequestOptions,
  roundUsd,
  summarizeAgent,
  summarizeDetection,
  unusableAnswer,
} from "./utils";

/**
 * AgenticFinanceGraphActionProvider gives agents read-only access to Agentic Finance Graph, an
 * independent ledger of money held and spent by ERC-8004 agents on Base. It lets an agent check
 * another agent, or a payment destination, before it pays: from observed, receipt-checked
 * payments rather than self-declared metadata.
 *
 * No wallet, key or account is needed, and nothing in this provider can move funds.
 */
export class AgenticFinanceGraphActionProvider extends ActionProvider {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;

  /**
   * Constructor for the AgenticFinanceGraphActionProvider class.
   *
   * @param config - Optional configuration (API base URL, API key for the full tier, timeout)
   */
  constructor(config: AgenticFinanceGraphActionProviderConfig = {}) {
    super("agentic_finance_graph", []);

    const baseUrl = new URL(config.baseUrl ?? AGENTIC_FINANCE_GRAPH_API_URL);
    if (baseUrl.protocol !== "https:") {
      throw new Error("The Agentic Finance Graph baseUrl must be an https:// URL.");
    }
    this.baseUrl = baseUrl.href.replace(/\/+$/, "");
    this.apiKey = config.apiKey ?? process.env.AGENTIC_FINANCE_GRAPH_API_KEY;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  /**
   * Checks an ERC-8004 agent on Base: its liveness level, bound wallet, counted payments,
   * open incidents and most recent detections.
   *
   * @param args - The agent to check
   * @returns A JSON string with the agent check, or an error message
   */
  @CreateAction({
    name: "check_agent",
    description: `This tool checks an ERC-8004 agent on Base against Agentic Finance Graph, an independent ledger that reads the payment receipts of every wallet bound to a Base agent registration.
Use it before trusting, hiring or paying another agent, or when asked what an agent has actually done with money.

It takes the following input:
- agent: the agent's ERC-8004 token id on Base (e.g. "57657"), its slug ("8004-base-57657"), or the wallet address bound to it (0x...)

It returns:
- whether the agent is ranked, and its liveness level: L7 = made a payment that left its control, L8 = L7 and holds at least $10 in stablecoins, L9 = L8 and paid at least three independent counterparties in the last 30 days
- its bound wallet, how the binding was established, its stablecoin balance and any EIP-7702 delegate
- its counted payments: count and USD total, the last 30 days, distinct counterparties, first and last payment
- open incidents and its most recent detections (null when they could not be read)

Important notes:
- Most registered agents have never been observed paying anyone. For them this returns ranked: false, which describes their history and is not proof of fraud
- A detection is an observed pattern with a time, not a verdict
- Use get_agent_statement for the agent's latest signed statement before paying it
- Every result carries the time it was measured; quote it with any figure`,
    schema: CheckAgentSchema,
  })
  async checkAgent(args: z.infer<typeof CheckAgentSchema>): Promise<string> {
    try {
      const lookup = await getJson<AgentLookupResponse>(
        this.baseUrl,
        `/api/agents?q=${encodeURIComponent(args.agent)}`,
        this.requestOptions(),
      );
      // Only a clear "not ranked" is an answer: an incomplete one says nothing about the agent.
      const agent = lookup.body?.agent;
      const ranked = lookup.body?.ranked;
      if (lookup.status !== 200 || !(ranked === false || (ranked === true && agent))) {
        throw unusableAnswer(lookup.status);
      }

      const measuredAt = cleanText(lookup.body?.as_of, "time");
      if (!ranked || !agent) {
        return JSON.stringify(
          {
            query: args.agent,
            chain: BASE_MAINNET,
            measured_at: measuredAt,
            ranked: false,
            liveness: null,
            summary:
              "No ERC-8004 registration matching this query has been observed making a payment that left its control on Base. A registration on its own is a name, not evidence that the agent is live.",
            source: this.baseUrl,
          },
          null,
          2,
        );
      }

      const detections = await this.recentDetections(agent.id);

      return JSON.stringify(
        {
          query: args.agent,
          measured_at: measuredAt,
          ranked: true,
          ...summarizeAgent(agent, this.baseUrl),
          recent_detections: detections,
          definition: `${this.baseUrl}/def/rank.l7plus.v2`,
          next_step:
            "Before paying this agent, call get_agent_statement for its latest signed statement.",
          source: this.baseUrl,
        },
        null,
        2,
      );
    } catch (error: unknown) {
      return `Error checking agent: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  /**
   * Fetches an agent's latest signed 3-hour statement and evaluates the ledger's published
   * check-before-you-pay rule.
   *
   * @param args - The agent whose statement to fetch
   * @returns A JSON string with the statement and the check result, or an error message
   */
  @CreateAction({
    name: "get_agent_statement",
    description: `This tool fetches the latest signed statement of a ranked ERC-8004 agent on Base from Agentic Finance Graph, and evaluates it with the ledger's published check-before-you-pay rule.
Use it immediately before paying another agent.

It takes the following input:
- agent: the agent's ERC-8004 token id on Base (e.g. "57657"), its slug ("8004-base-57657"), or the wallet address bound to it (0x...)

It returns:
- the 3-hour window the statement covers
- payments out, split into counted spend and routing hops, what left the agent's control, income in, and open flags (amounts in USD)
- a check result: passes, plus the reasons it may not (stale, chain_ok, flags)
- the statement hash, the hash it chains to, its Merkle proof and the Ed25519-signed root, so the statement can be verified without trusting the ledger

Important notes:
- Statements exist only for agents at L7 or above; for any other agent this returns found: false
- passes is false when the newest window closed more than nine hours ago (stale), the hash chain is broken (chain_ok: false), any flag is open, or one of these three is missing from the answer (null)
- A failed check means the agent's record cannot be relied on right now, not that the agent is malicious`,
    schema: GetAgentStatementSchema,
  })
  async getAgentStatement(args: z.infer<typeof GetAgentStatementSchema>): Promise<string> {
    try {
      const result = await getJson<StatementResponse>(
        this.baseUrl,
        `/api/statement/${encodeURIComponent(args.agent)}`,
        this.requestOptions(),
      );

      if (result.status === 404) {
        return JSON.stringify(
          {
            query: args.agent,
            found: false,
            summary:
              "No statement exists for this agent. Statements are written only for agents at L7 or above, meaning a payment from a bound wallet left the agent's control. Use check_agent to see the agent's history.",
            source: this.baseUrl,
          },
          null,
          2,
        );
      }
      if (result.status !== 200 || !result.body?.latest?.statement) {
        throw unusableAnswer(result.status);
      }

      const body = result.body;
      const latest = body.latest;
      const statement = latest.statement;
      const flags = Array.isArray(statement.flags) ? statement.flags : null;
      const stale = cleanBoolean(body.stale);
      const chainOk = cleanBoolean(body.chain_ok);

      return JSON.stringify(
        {
          query: args.agent,
          found: true,
          token_id: cleanText(body.token_id, "identifier"),
          chain: BASE_MAINNET,
          wallet: cleanAddress(statement.wallet),
          window: {
            start: cleanText(latest.window_start, "time"),
            end: cleanText(latest.window_end, "time"),
            age_hours: cleanNumber(body.age_hours),
          },
          statement: {
            payments_out: cleanText(statement.outCount, "count"),
            out_usd: formatUsdcBaseUnits(statement.outSum),
            counted_spend_usd: formatUsdcBaseUnits(statement.spendSum),
            routing_hops_usd: formatUsdcBaseUnits(statement.routeSum),
            receipt_not_read_yet_usd: formatUsdcBaseUnits(statement.uncheckedSum),
            left_control_usd: formatUsdcBaseUnits(statement.leftControl),
            payments_in: cleanText(statement.inCount, "count"),
            in_usd: formatUsdcBaseUnits(statement.inSum),
            flags:
              flags && flags.slice(0, MAX_LIST_ENTRIES).map(flag => cleanText(flag, "identifier")),
          },
          check_before_you_pay: {
            // Each of the three has to be there and be good: a missing answer is not a pass.
            passes: stale === false && chainOk === true && flags?.length === 0,
            stale,
            chain_ok: chainOk,
            open_flags: flags && flags.length,
            rule: "Refuse if stale is true (the newest window closed more than nine hours ago), if chain_ok is false, if any flag is open, or if one of these is null (it could not be read).",
          },
          proof: {
            hash: cleanText(latest.hash, "hash"),
            prev_hash: cleanText(latest.prev_hash, "hash"),
            leaf: cleanText(latest.leaf, "hash"),
            leaf_index: cleanNumber(latest.leaf_index),
            merkle_proof: Array.isArray(latest.proof)
              ? latest.proof.slice(0, MAX_PROOF_NODES).map(node => cleanText(node, "hash"))
              : [],
            root: cleanText(latest.root, "hash"),
            root_signature: cleanText(latest.root_signature, "signature"),
            key_id: cleanText(latest.key_id, "identifier"),
            published_at: cleanText(latest.published_at, "time"),
            verify:
              "keccak256(canonical statement) must equal hash; leaf = keccak256(uint256(agentId) || hash); folding the proof with sorted-pair keccak256 must reach root; the root's Ed25519 signature must verify against the key published at the roots_and_key URL.",
            roots_and_key: `${this.baseUrl}/api/statements`,
          },
          definition: `${this.baseUrl}/def/agent.statement.v1`,
          source: this.baseUrl,
        },
        null,
        2,
      );
    } catch (error: unknown) {
      return `Error fetching agent statement: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  /**
   * Checks a payment destination on Base: how many registered and ranked agents have paid it,
   * whether it is a listed x402 seller, and whether it is itself a ranked agent's wallet.
   *
   * @param args - The payee address or x402 resource URL
   * @returns A JSON string with the payee check, or an error message
   */
  @CreateAction({
    name: "check_payee",
    description: `This tool checks a payment destination on Base before the agent sends money to it, using Agentic Finance Graph's record of counted agent payments.
Use it before paying an x402 endpoint or any address the agent has not paid before.

It takes the following input:
- payee: a 0x address on Base (for example the payTo of an x402 payment request), or the https:// URL of an x402 resource listed in the x402 Bazaar

It returns:
- how many counted payments registered agents have made to it, from how many distinct agents, and how many of those agents are ranked (L7 or above)
- when it was first and last paid
- payments left out of the count: routing hops, history from before the paying agent was registered, and receipts not read yet
- whether it is a listed x402 seller, with its resource count and calls in the last 30 days (this and the line above are left out when no registered agent has paid the address)
- is_ranked_agent_wallet: the ranked agent whose bound wallet this address is, or false
- planted_copy: whether the address was planted as a look-alike in an agent wallet's payment history, or runs the code such copies run
- wallet_taken_over: whether a program on the wallet hands a payment on at once to an address that collects from other people's wallets
- dead_end: whether nobody holds a key for the address, as with a burn address
- warnings: a plain sentence for each of these three that is true
- unverified: the checks that could not be made; their answer is null

Important notes:
- A check named in unverified has not been passed: ask again before relying on it
- A URL is resolved to the address the directory lists for its site, and all checks are made on that address
- Counts only: the list of payers is not returned
- Before paying an x402 payment request, use check_x402_payment, which also checks the payTo against the resource's site and the usual price
- An address no registered agent has paid is new to the ledger. That is worth knowing before a large payment, but it is not proof that the address is unsafe`,
    schema: CheckPayeeSchema,
  })
  async checkPayee(args: z.infer<typeof CheckPayeeSchema>): Promise<string> {
    try {
      const isAddress = args.payee.startsWith("0x");
      // The directory is asked by site, so the path and query of a URL stay here.
      const query = isAddress
        ? `address=${args.payee}`
        : `endpoint=${encodeURIComponent(new URL(args.payee).origin)}`;
      const request = getJson<CounterpartyResponse>(
        this.baseUrl,
        `/api/counterparty?${query}`,
        this.requestOptions(),
      );
      // For a URL, the address to check is known only once the directory has named it.
      const address = isAddress ? args.payee : cleanAddress((await request).body?.address);
      const [payee, rankedAgent, facts] = await Promise.all([
        request,
        this.fetchRankedAgent(address),
        this.fetchAddressFacts(address),
      ]);

      if (!isAddress && payee.status === 404) {
        return JSON.stringify(
          {
            payee: args.payee,
            found: false,
            summary:
              "The x402 Bazaar lists no Base payTo address for the site of this URL, so the ledger cannot map it to an address. Check the payTo address from the payment request instead.",
            source: this.baseUrl,
          },
          null,
          2,
        );
      }
      if (!isAddress && payee.status === 409) {
        return JSON.stringify(
          {
            payee: args.payee,
            found: false,
            addresses_listed_for_site: Array.isArray(payee.body?.addresses)
              ? payee.body.addresses
                  .slice(0, MAX_LIST_ENTRIES)
                  .map(cleanAddress)
                  .filter(listed => listed !== null)
              : [],
            summary:
              "The x402 Bazaar lists more than one Base payTo address for the site of this URL, so none of them was checked. Check the payTo address from the payment request instead.",
            source: this.baseUrl,
          },
          null,
          2,
        );
      }
      if (payee.status === 400) {
        return "Error checking payee: the API did not accept this payee (HTTP 400)";
      }
      // A 404 for an address means that no registered agent has paid it yet. That is an answer.
      const neverPaid = payee.status === 404;
      if (!neverPaid && (payee.status !== 200 || !payee.body)) {
        throw unusableAnswer(payee.status);
      }

      const record: Partial<CounterpartyResponse> = (!neverPaid && payee.body) || {};
      const counted = neverPaid ? 0 : cleanNumber(record.n_payments);
      const distinctAgents = neverPaid ? 0 : cleanNumber(record.distinct_payers);
      const distinctRanked = neverPaid ? 0 : cleanNumber(record.distinct_l7_payers);
      const lastPaidAt = cleanText(record.last_seen, "time");

      const { warnings, unverified } = describeAddressFacts(facts);
      if (rankedAgent === null) {
        unverified.push("is_ranked_agent_wallet");
      }
      const countLine: string[] = [];
      if (counted === null || distinctAgents === null || distinctRanked === null) {
        unverified.push("paid_by_registered_agents");
      } else if (counted > 0) {
        countLine.push(
          `${distinctAgents} registered agents (${distinctRanked} of them ranked) made ${counted} counted payments to this destination${lastPaidAt ? `, the latest at ${lastPaidAt}` : ""}.`,
        );
      } else {
        countLine.push("No registered agent has made a counted payment to this destination yet.");
      }

      return JSON.stringify(
        {
          payee: args.payee,
          address,
          resolved_from_url: isAddress ? null : args.payee,
          chain: BASE_MAINNET,
          measured_at: cleanText(record.as_of, "time"),
          found: true,
          paid_by_registered_agents: {
            counted_payments: counted,
            distinct_agents: distinctAgents,
            distinct_ranked_agents: distinctRanked,
            first_paid_at: cleanText(record.first_seen, "time"),
            last_paid_at: lastPaidAt,
          },
          // These two are left out when no agent has paid the address: the answer says nothing then.
          not_counted: neverPaid
            ? undefined
            : {
                routing_hop_payments: cleanNumber(record.routing_hops_excluded?.payments),
                pre_registration_payments: cleanNumber(record.pre_registration_excluded?.payments),
                receipt_not_read_yet_payments: cleanNumber(record.receipt_not_read_yet?.payments),
              },
          x402_seller: neverPaid
            ? undefined
            : record.x402_seller
              ? {
                  resources: cleanNumber(record.x402_seller.resources),
                  calls_30d: cleanNumber(record.x402_seller.calls_30d),
                }
              : null,
          is_ranked_agent_wallet: rankedAgent,
          planted_copy: facts.planted,
          wallet_taken_over: facts.takenOver,
          dead_end: facts.deadEnd,
          warnings,
          unverified,
          summary: [...warnings, ...describeUnverified(unverified), ...countLine].join(" "),
          definition: `${this.baseUrl}/def/cp.payers.l7.v1`,
          source: this.baseUrl,
        },
        null,
        2,
      );
    } catch (error: unknown) {
      return `Error checking payee: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  /**
   * Checks an x402 payment request on Base before the agent signs it: whether the payTo address
   * is listed for the site being bought from, whether it is a planted look-alike, and how the
   * amount compares with what that address is usually paid.
   *
   * @param args - The payTo address, the resource URL and, optionally, the amount in USDC
   * @returns A JSON string with the payment check, or an error message
   */
  @CreateAction({
    name: "check_x402_payment",
    description: `This tool checks an x402 payment request on Base before the agent signs it, using Agentic Finance Graph's record of every signed USDC payment on Base and the public x402 directory.
Use it right before paying an x402 endpoint, with the payTo, the resource URL and the amount from the payment requirements.

In x402 the server names the address to pay. This tool compares that address with records the server does not control.

It takes the following inputs:
- payTo: the payTo address of the payment request (0x... on Base)
- resource: the https:// URL of the resource being bought
- amountUsdc: optional, the amount asked for in USDC, for example "0.01"

It returns:
- site_check.match: whether the public x402 directory lists this payTo for the resource's site: listed_for_this_site, listed_for_same_domain, listed_for_another_site, site_listed_with_other_addresses, domain_listed_with_other_addresses, or not_known
- planted_copy: whether the payTo was planted as a look-alike in an agent wallet's payment history, or runs the code such copies run
- wallet_taken_over: whether a program on the payTo wallet hands a payment on at once to an address that collects from other people's wallets
- dead_end: whether nobody holds a key for the payTo, as with a burn address
- seller: the signed USDC payments the payTo received in the days the ledger keeps, from how many wallets, and how many of them came back on another day
- price: its most common exact price and that price's share, the median and the largest payment; with an amount, how often exactly that amount was paid and whether it is above every payment seen
- warnings: plain sentences for a planted copy, a wallet that was taken over, an address nobody holds a key for, a payTo listed for another site, a site listed with other addresses, or an amount above every payment seen
- unverified: the checks that could not be made; their answer is null

Important notes:
- A check named in unverified has not been passed: ask again before relying on it
- Compare the payTo with the address you expected by plain equality as well; this tool adds evidence, it does not replace that comparison
- No warning is not a guarantee, and a mismatch is not proof of fraud: a new address of a listed site is not in the directory yet
- Quote the measurement time with any figure`,
    schema: CheckX402PaymentSchema,
  })
  async checkX402Payment(args: z.infer<typeof CheckX402PaymentSchema>): Promise<string> {
    try {
      // The directory is asked by site, so the path and query of the resource stay here.
      const host = new URL(args.resource).hostname;
      const amount = args.amountUsdc ? `&amount=${encodeURIComponent(args.amountUsdc)}` : "";
      const [seller, facts] = await Promise.all([
        getJson<SellerResponse>(
          this.baseUrl,
          `/api/seller?address=${args.payTo}&site=${encodeURIComponent(host)}${amount}`,
          this.requestOptions(),
        ),
        this.fetchAddressFacts(args.payTo),
      ]);

      if (seller.status === 400) {
        return "Error checking x402 payment: the API did not accept this payment request (HTTP 400). The resource needs a public host name, and the amount has to be above zero.";
      }
      if (seller.status !== 200 || !seller.body) {
        throw unusableAnswer(seller.status);
      }

      const record = seller.body;
      const hostCheck = record.host_check;
      const match = SITE_MATCHES.find(known => known === hostCheck?.match) ?? null;
      const site = cleanText(hostCheck?.site, "hostname") ?? host;
      const listedUnder = cleanText(hostCheck?.this_address_listed_under, "hostname");
      const share = cleanNumber(record.price?.share_at_most_common);
      const singleUsualPrice = share !== null && share >= 0.5;
      const price = record.price
        ? {
            most_common_usd: cleanNumber(record.price.most_common_usd),
            share_at_most_common: share,
            median_usd: cleanNumber(record.price.median_usd),
            largest_usd: cleanNumber(record.price.largest_usd),
            distinct_amounts: cleanNumber(record.price.distinct_amounts),
            single_usual_price: singleUsualPrice,
          }
        : null;
      const yourAmount = record.your_amount
        ? {
            usdc: cleanNumber(record.your_amount.usd),
            payments_of_exactly_this_amount: cleanNumber(
              record.your_amount.payments_of_exactly_this_amount,
            ),
            times_the_most_common: singleUsualPrice
              ? cleanNumber(record.your_amount.times_the_most_common)
              : null,
            above_every_payment_seen: cleanBoolean(record.your_amount.above_the_largest_seen),
          }
        : null;

      const listed = cleanBoolean(record.listed?.value);
      const payments = cleanNumber(record.paid?.payments);
      // An address nobody has paid has no amount to compare with. That is an answer.
      const amountNotCompared =
        args.amountUsdc !== undefined &&
        (yourAmount === null || yourAmount.above_every_payment_seen === null);

      const { warnings, unverified } = describeAddressFacts(facts);
      if (match === null) {
        unverified.push("site_check");
      }
      if (listed === null || payments === null) {
        unverified.push("seller");
      }
      if (amountNotCompared && payments !== 0) {
        unverified.push("your_amount");
      }
      if (match === "listed_for_another_site") {
        warnings.push(
          `The public x402 directory lists this payTo under ${listedUnder ?? "another site"}, not under ${site}.`,
        );
      }
      if (match === "site_listed_with_other_addresses") {
        warnings.push(
          `The public x402 directory lists other payTo addresses for ${site}, and not this one.`,
        );
      }
      if (yourAmount?.above_every_payment_seen) {
        warnings.push(
          "The amount asked for is above every signed payment this payTo received in the days the ledger keeps.",
        );
      }

      // What the records clear is said only when all of them were read.
      const allRead = unverified.length === 0;
      const outcome =
        match === "listed_for_this_site"
          ? `The public x402 directory lists this payTo for ${site}${allRead ? ", and it is not a known planted copy" : ""}.`
          : `${allRead ? "No warning from the records, but the" : "The"} public x402 directory could not confirm this payTo for ${site}.`;
      const nothingToCompare =
        amountNotCompared && payments === 0
          ? ["No signed payment to it is on record, so the amount could not be compared."]
          : [];

      return JSON.stringify(
        {
          pay_to: args.payTo,
          resource: args.resource,
          chain: BASE_MAINNET,
          measured_at: cleanText(record.as_of, "time"),
          site_check: {
            match,
            site,
            listed_under: listedUnder,
            addresses_listed_for_site: cleanNumber(hostCheck?.site_addresses_listed),
          },
          planted_copy: facts.planted,
          wallet_taken_over: facts.takenOver,
          dead_end: facts.deadEnd,
          seller: {
            listed,
            service_host: cleanText(record.listed?.service_host, "hostname"),
            payments,
            paying_wallets: cleanNumber(record.paid?.paying_wallets),
            days_with_payments: cleanNumber(record.paid?.days_with_payments),
            wallets_that_came_back: cleanNumber(record.paid?.wallets_that_came_back_another_day),
            window_from: cleanText(record.window?.from, "time"),
          },
          price,
          your_amount: yourAmount,
          warnings,
          unverified,
          summary: [
            ...(warnings.length ? warnings : [outcome]),
            ...nothingToCompare,
            ...describeUnverified(unverified),
          ].join(" "),
          definitions: [
            `${this.baseUrl}/def/seller.host.v1`,
            `${this.baseUrl}/def/seller.facts.v1`,
            `${this.baseUrl}/def/payee.facts.v12`,
            `${this.baseUrl}/def/wallet.taken_over.v2`,
          ],
          source: this.baseUrl,
        },
        null,
        2,
      );
    } catch (error: unknown) {
      return `Error checking x402 payment: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  /**
   * Returns the headline figures of AI-agent money on Base, each with its unit, measurement
   * time and definition id.
   *
   * @param _ - No inputs
   * @returns A JSON string with the headline figures, or an error message
   */
  @CreateAction({
    name: "get_agent_economy_overview",
    description: `This tool returns the headline figures of AI-agent money on Base from Agentic Finance Graph.
Use it to answer questions about the size and health of the agent economy on Base.

It takes no inputs.

It returns, each with its value, unit, measurement time and definition id:
- ERC-8004 registrations on Base, agents seen paying (L7+), still funded (L8+) and paying several independent counterparties (L9)
- counted spending, how much of it went into positions the payer still holds, and how much left its control
- routing hops excluded from spending
- spending on the last day and the 7-day daily average, and the median payment
- detections in the last 7 days, live incidents, and agent wallets targeted by address poisoning in the last 7 days

Important notes:
- Counted spending excludes routing hops and payments from before an agent was registered; the excluded amount is published beside it
- Quote the measurement time with any figure`,
    schema: GetAgentEconomyOverviewSchema,
  })
  async getAgentEconomyOverview(_: z.infer<typeof GetAgentEconomyOverviewSchema>): Promise<string> {
    try {
      const result = await getJson<StateResponse>(
        this.baseUrl,
        "/api/state",
        this.requestOptions(),
      );
      if (result.status !== 200 || !result.body?.measured) {
        throw unusableAnswer(result.status);
      }

      const figures: Record<string, unknown> = {};
      for (const key of OVERVIEW_FIGURES) {
        const figure = result.body.measured[key];
        const value = cleanNumber(figure?.value);
        if (!figure || value === null) {
          continue;
        }
        const unit = cleanText(figure.unit, "identifier");
        const definitionId = cleanText(figure.definition_id, "identifier");
        figures[key] = {
          value: unit === "USD" ? roundUsd(value) : value,
          unit,
          measured_at: cleanText(figure.as_of, "time"),
          stale: cleanBoolean(figure.stale),
          definition: definitionId && `${this.baseUrl}/def/${definitionId}`,
        };
      }

      return JSON.stringify(
        {
          chain: BASE_MAINNET,
          measured_at: cleanText(result.body.as_of, "time"),
          figures,
          source: this.baseUrl,
        },
        null,
        2,
      );
    } catch (error: unknown) {
      return `Error fetching agent economy overview: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  /**
   * Checks if the Agentic Finance Graph action provider supports the given network.
   * The provider only reads a public API and never uses the wallet, so it works with any network.
   *
   * @returns True, as these read-only actions are supported on all networks.
   */
  supportsNetwork(): boolean {
    return true;
  }

  /**
   * Fetches the most recent detections for an agent. Detections enrich an agent check, so a
   * failure here is reported in the result instead of failing the whole check.
   *
   * @param agentId - The ledger's id for the agent (e.g. act_8453_57657)
   * @returns The most recent detections, or null if they could not be fetched
   */
  private async recentDetections(agentId: string) {
    try {
      const result = await getJson<DetectionsResponse>(
        this.baseUrl,
        `/api/detections?actor=${encodeURIComponent(agentId)}&limit=${MAX_AGENT_DETECTIONS}`,
        this.requestOptions(),
      );
      if (result.status !== 200 || !Array.isArray(result.body?.detections)) {
        return null;
      }
      return result.body.detections.slice(0, MAX_AGENT_DETECTIONS).map(summarizeDetection);
    } catch {
      return null;
    }
  }

  /**
   * Asks which ranked agent's bound wallet an address is. Never throws.
   *
   * @param address - The address to look up, or null when there is none to ask about
   * @returns The agent, false when it is no ranked agent's wallet, or null when it could not be read
   */
  private async fetchRankedAgent(address: string | null) {
    if (!address) {
      return null;
    }
    try {
      const { status, body } = await getJson<AgentLookupResponse>(
        this.baseUrl,
        `/api/agents?q=${encodeURIComponent(address)}`,
        this.requestOptions(),
      );
      if (status === 200 && body?.ranked === false) {
        return false;
      }
      if (status !== 200 || body?.ranked !== true || !body.agent) {
        return null;
      }
      const agent = summarizeAgent(body.agent, this.baseUrl);
      return {
        token_id: agent.token_id,
        liveness: agent.liveness.level,
        profile: agent.profile,
      };
    } catch {
      return null;
    }
  }

  /**
   * Asks whether an address was planted as a look-alike copy, whether somebody else has taken over
   * its wallet, and whether anybody holds a key for it. Never throws.
   *
   * @param address - The address to look up, or null when there is none to ask about
   * @returns For each question true or false, or null when the answer could not be read
   */
  private async fetchAddressFacts(address: string | null): Promise<AddressFacts> {
    const unread: AddressFacts = { planted: null, takenOver: null, deadEnd: null };
    if (!address) {
      return unread;
    }
    try {
      const { status, body } = await getJson<PlantedResponse>(
        this.baseUrl,
        `/api/planted?address=${encodeURIComponent(address)}`,
        this.requestOptions(),
      );
      if (status !== 200 || !body) {
        return unread;
      }
      const planted = cleanBoolean(body.planted);
      // The API answers with dead_end or with taken_over: a wallet without a key has no taker.
      return body.dead_end
        ? { planted, takenOver: false, deadEnd: true }
        : {
            planted,
            takenOver: cleanBoolean(body.taken_over?.now),
            deadEnd: body.taken_over ? false : null,
          };
    } catch {
      return unread;
    }
  }

  /**
   * Builds the options shared by every request.
   *
   * @returns The request options
   */
  private requestOptions(): RequestOptions {
    return { apiKey: this.apiKey, timeoutMs: this.timeoutMs };
  }
}

/**
 * Creates a new instance of the Agentic Finance Graph action provider.
 *
 * @param config - Optional configuration (API base URL, API key for the full tier, timeout)
 * @returns A new AgenticFinanceGraphActionProvider instance
 */
export const agenticFinanceGraphActionProvider = (
  config?: AgenticFinanceGraphActionProviderConfig,
) => new AgenticFinanceGraphActionProvider(config);
