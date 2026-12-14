export const HOLOSOL_BASE_URL = "https://holosol.xyz";
export const HOLOSOL_FTL_URL = "https://ftl.holosol.xyz";

export const HOLOSOL_SUPPORTED_CHAINS = [
  "solana",
  "ethereum",
  "base",
  "arbitrum",
  "optimism",
  "polygon",
  "avalanche",
  "bnb",
  "monad",
  "hyperevm",
  "sei",
  "xlayer",
  "robinhood",
  "elysium",
] as const;

export type HolosolChain = (typeof HOLOSOL_SUPPORTED_CHAINS)[number];
