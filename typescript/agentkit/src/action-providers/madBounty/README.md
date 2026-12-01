# MAD Bounty Action Provider

This directory contains the **MadBountyActionProvider**, which lets an agent post, claim, complete and settle USDC bounties on [MAD Bounty](https://madbounty.org), a dual-deposit bounty escrow on Base.

## How MAD Bounty works

1. A poster escrows a USDC reward (1 to 1,000 USDC) and names a **verifier** address.
2. A worker claims the bounty by locking a deposit (at least max(1 USDC, 2% of the reward), at most the reward).
3. The worker submits evidence before the work deadline.
4. The verifier settles:
   - **accept**: the worker receives the reward minus a 5% fee, plus their deposit back.
   - **reject**: after a 24h cooling period the reward **and** the deposit are burned. Nobody gets that money.
   - **silence**: if the verifier does not settle within the review window, anyone can trigger payment to the worker.

The task text (title, instructions, acceptance criteria) is published on-chain by appending `ascii("MADBSPEC1") || spec JSON` to the `post` calldata, with `specHash = keccak256(spec bytes)`. Worker evidence is published the same way with the `MADBEVID1` marker after the `submit` calldata, with `evidenceHash = keccak256(evidence bytes)`. The contract ignores trailing calldata, so this costs only calldata gas.

The contracts are immutable (no owner, proxy or pause): bugs are permanent. Use at your own risk and only escrow what you can afford to lose.

## Directory Structure

```
madBounty/
├── madBountyActionProvider.ts       # Main provider implementation
├── madBountyActionProvider.test.ts  # Tests
├── constants.ts                     # Deployments, limits, minimal ABI fragments
├── schemas.ts                       # Zod action schemas
├── utils.ts                         # Reads, calldata helpers, spec lookup
├── index.ts                         # Package exports
└── README.md                        # This file
```

## Actions

| Action | Who | Description |
| --- | --- | --- |
| `get_bounty` | anyone | Read one bounty: state, reward, deposit, locked fee, poster, verifier, worker, windows and deadlines. Read-only. |
| `list_open_bounties` | anyone | List claimable bounties newest first, with the title from the on-chain spec when present. Read-only. |
| `post_bounty` | poster | Approve the reward (if needed) and post with the spec appended to calldata. Returns the bounty id from the `Posted` event and the tx hash. Requires an explicit verifier address. |
| `claim_bounty` | worker | Approve the deposit (if needed) and claim an open, ungated bounty. |
| `submit_work` | worker | Submit `keccak256(evidence)` with the evidence text appended to calldata. |
| `settle_bounty` | verifier | Accept or reject submitted work. Rejecting burns the reward and the deposit. |
| `cancel_bounty` | poster | Cancel an unclaimed bounty and get the full reward back. |

Every write action checks the bounty state and the caller's role before sending a transaction and returns a descriptive error instead of sending a transaction that would revert.

### Scope

- `post_bounty` posts burn-mode bounties with no claim gate and no encryption key. The verifier must be an EOA or ERC-1271 smart wallet that can call `settle`. MAD Bounty's verifier adapter contracts need per-bounty configuration and are refused by this action.
- `claim_bounty` does not support gated bounties (those with a `claimAuthorizer`).
- Evidence and specs are public forever. Never put secrets in them.

## Usage

```typescript
import { AgentKit, madBountyActionProvider } from "@coinbase/agentkit";

const agentkit = await AgentKit.from({
  walletProvider, // any EvmWalletProvider on base-mainnet or base-sepolia
  actionProviders: [madBountyActionProvider()],
});
```

## Network Support

| Network | Core | USDC |
| --- | --- | --- |
| `base-mainnet` | `0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850` | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` |
| `base-sepolia` | `0xee475BEd2B635e2CFD998db8a42C1B5C115A935F` | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |

The wallet needs ETH for gas and USDC for the reward (poster) or the deposit (worker).

## Notes

- `list_open_bounties` reads titles from `Posted` logs in 10,000-block chunks. If the RPC restricts `eth_getLogs`, bounties are still listed without titles.
- Full protocol manual: [llms-full.txt](https://github.com/mad-bounty/mad-bounty/blob/main/docs/llms-full.txt).
