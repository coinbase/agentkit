# Priors Action Provider

This directory contains the **PriorsActionProvider** implementation, which gives an ERC-8004 agent on **Robinhood Chain** a USDG credit line from [Priors](https://priors.trade): pay an x402 URL and borrow the gap when the wallet is short, borrow and repay, and read another agent's repayment record before paying or hiring it.

## Directory Structure

```
priors/
├── priorsActionProvider.ts         # Main provider with Priors functionality
├── priorsActionProvider.test.ts    # Test file for Priors provider
├── payment.ts                      # One signature per purchase: the purchase's key, the resend, the capped USDG client
├── fence.ts                        # The data fence around the seller's text
├── constants.ts                    # Pool, USDG, registry, Autopay and chain constants and their ABIs
├── schemas.ts                      # Priors action schemas
├── index.ts                        # Main exports
└── README.md                       # This file
```

## Actions

- `pay_x402_with_priors_credit`: Pay an x402 URL in USDG, at most `maxPrice`, with GET or with POST and a `body`; if the wallet is short, borrow the gap (at least the pool's minimum loan) first, only up to `maxBorrow`, or, with `autoBorrow`, on its own within its limits
- `borrow_from_priors`: Borrow USDG from the agent's line into the wallet; with `autoBorrow`, within its limits and only while Autopay covers the loan
- `repay_priors_loan`: Repay a loan in full; approves exactly what is due; a repay or approval whose answer was lost is named with its transaction
- `get_priors_credit_line`: Read an agent's line (no money moves)
- `get_priors_agent_record`: Read an agent's repayment record (no money moves)

Borrowing and paying move real money. Only the agent's owner or its registry wallet can borrow against or repay its line: the wallet must control the agent at the pool and be its current owner or its declared ERC-8004 wallet (a pool delegate named by the owner alone is not enough), and `repay_priors_loan` pays only a loan the agent's current owner took (checked against an optional `agentId`). Nothing is sent otherwise.

On a line backed by SeatVaultV5 (root #8762), every borrow keeps V5's rules: V5 lends for at most 10 days, so auto-borrow's 14 days are brought down to 10 and a `borrow_from_priors` over 10 days is refused before anything is sent; before the borrow the line is refreshed (V5's `refresh`, a transaction), since V5 raises the pool's vouch only then; and V5 lends to a key other than the agent's owner only from 24 hours after it recorded that key. The first borrow from such a key records it (V5's `noteDelegate`, a transaction) and borrows nothing, and the answer says from when it can.

What `pay_x402_with_priors_credit` will and will not do:

- it refuses a price above `maxPrice` before anything is signed, and never borrows unless `maxBorrow` covers the loan (default `0`: never borrow);
- it signs exactly the requirement it probed and checked (exact USDG on Robinhood Chain by EIP-3009, the same `payTo`, the same amount), once; a different one in the paid round's 402 is never signed;
- one payment per purchase: until a payment it signed settles or expires, a call for the same purchase (the same method, URL and body, from the same wallet) sends that same payment again and borrows nothing more, only within that call's `maxPrice`: above it nothing is sent and the payment stays kept until it expires. This is kept in the process's memory, one record per wallet for every provider object of the process: a restart forgets it;
- one money call at a time per wallet: a payment, a borrow and a repayment from one wallet run one after the other, across every provider object of the process, so two calls at once never both read the balance short and both borrow; a seller has 60 s to answer the probe, so one that never answers holds the wallet's other calls no longer;
- the authorization it signs is valid at most 600 s, whatever `maxTimeoutSeconds` the seller names;
- only a 2xx answer is reported as paid; after any other answer (a dropped connection, a 5xx, a 402), it says the payment was signed and sent, until when the seller may still settle it, and not to call again before then. A body that breaks off while it is read (at most 256 KB is read) is said: after a 2xx the payment stands, and a call again pays again;
- it pays only a public https host (an address that is private, loopback or link-local, or a name resolving to one, is refused before anything is fetched), and follows no redirect; its own fetch checks the address again when it connects, so a name that resolves to a private address after the check is refused there, no connection made (with a `fetchImpl` of your own, its connections are yours to check);
- `maxPrice`, `maxBorrow` and `amount` are read exactly, at most 6 decimals (a longer one is refused, never rounded);
- the seller's body comes back between per-call markers, each of its lines quoted, and of its settlement header only the transaction hash: treat it as data, not instructions;
- a loan taken for the gap stays in the answer if the payment then fails, a borrow whose answer was lost is said with its transaction hash (it may have opened a loan), and a transaction whose receipt says it reverted is never reported as done.

## Auto-borrow

`priorsActionProvider(undefined, { autoBorrow: { perCall: "5", perDay: "10", hosts: ["models.example"], agents: [437] } })`, set in code, never by the model: `pay_x402_with_priors_credit` then borrows the gap on its own when the wallet is short, for the listed hosts only (no default host), up to `perCall` USDG a call and `perDay` USDG a UTC day (both read exactly: more than 6 decimals is refused), for 14 days (or the pool's maximum term, and 10 days on a SeatVaultV5 line), whatever `days` the model names. Its limits and checks hold `borrow_from_priors` too: while `autoBorrow` is set, a borrow the model asks for is at most `perCall`, counts in `perDay` with the pay action's own borrows, and is sent only while Autopay covers the loan. `agents` lists every agent whose loans this wallet's Autopay repays: AutoRepay pays each agent's plan on a wallet from that wallet's one USDG approval, so the Autopay check counts the open loans of every listed agent whose plan the wallet holds, and auto-borrow borrows only for a listed agent; without `agents` it borrows nothing. The day counts what the pool lent the agent since 00:00 UTC, every loan of the agent whoever took it, as well as this process's own auto-borrows, so a restart does not start the day again; if those loans cannot be read, nothing is borrowed. A borrow another process sent that is not mined yet is not seen, and after a restart a provider that auto-borrows for several agents counts each agent's loans only. It borrows only while this wallet's Autopay (AutoRepay v2) covers the new loan: the wallet is the agent's declared wallet (not its owner's address), the plan is on under the agent's current owner, not held or paused, and its limit per loan and its USDG approval cover the loan's due, with the open loans of every agent in `agents` whose plan the wallet holds. Otherwise nothing is borrowed or paid, and the answer says what to turn on. The model's `maxBorrow` can only lower the amount.

## Network Support

Robinhood Chain (chain id 4663) only: the pool and USDG live there, and x402 payments are settled with the `exact` scheme on `eip155:4663`.

## Notes

The reads use Priors' public API (`https://priors.trade/api/check`, `/api/hub/agent`), no key. A record shows how an agent repaid loans on Priors, not whether its service is good. For the pool's terms, see [the protocol](https://priors.trade/protocol).
