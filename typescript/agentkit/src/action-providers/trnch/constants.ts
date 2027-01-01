import type { Hex } from "viem";

export const TRNCH_API = "https://trnch.fun/api/bot/v1";
export const ROBINHOOD_CHAIN_ID = "4663";

/** USDG on Robinhood Chain: what a buy pays with and what a sell receives. */
export const USDG: Hex = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
export const USDG_DECIMALS = 6;

export const REQUEST_TIMEOUT_MS = 30_000;
export const MAX_RESPONSE_BYTES = 256 * 1024;
export const MAX_HEAT_TOKENS = 50;
export const MAX_NEW_TOKENS = 25;
/** The registration message must be this fresh to be signed. */
export const REGISTER_WINDOW_MS = 10 * 60_000;
/** Above any swap these routers build on Robinhood Chain. */
export const MAX_SWAP_GAS = 10_000_000n;

const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const UNIVERSAL_ROUTER = "0x8876789976decbfcbbbe364623c63652db8c0904";

interface RouterContracts {
  /** Contract the swap may call. */
  target: string;
  /** Contracts the approval may name. */
  spenders: readonly string[];
}

const single = (address: string): RouterContracts => ({ target: address, spenders: [address] });

/**
 * Closed list of router contracts on Robinhood Chain (chainId 4663), lowercase.
 * A transaction or an approval naming any other contract is never sent.
 */
export const ROUTER_CONTRACTS: ReadonlyMap<string, RouterContracts> = new Map([
  ["kyberswap", single("0x6131b5fae19ea4f9d964eac0408e4408b66337b5")],
  [
    "lifi",
    {
      target: "0xb477751b76cf82d00a686a1232f5fcd772414af3",
      spenders: [
        "0xb477751b76cf82d00a686a1232f5fcd772414af3",
        "0x8eabb4e117fb70b346592e013855f6d825f50af1",
      ],
    },
  ],
  ["0x", single("0x0000000000001ff3684f28c67538d4d072c22734")],
  ["sushi", single("0x8e6fd69a77e88ee20ba4b4fbd59dfcda3ec0e98a")],
  ["1inch", single("0x111111125421ca6dc452d289314280a0f8842a65")],
  ["velora", single("0x6a000f20005980200259b80c5102003040001068")],
  ["nordstern", single("0x603206d6105217dd972e4ab30676a220ca393346")],
  ["flowrouter", single("0x8ad60fae44dd6aafd8a98b7f25ead026013efdf2")],
  ["direct", { target: UNIVERSAL_ROUTER, spenders: [PERMIT2, UNIVERSAL_ROUTER] }],
]);
