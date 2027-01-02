/**
 * The envelope every Landed API response comes in.
 */
export interface LandedEnvelope<T> {
  code: number;
  message: string;
  data?: T;
  reason?: string;
  errors?: string[];
}

/**
 * An asset Landed can swap, from `GET /swap/assets`.
 */
export interface LandedAsset {
  key: string;
  symbol: string;
  chain: string;
  decimals: number;
  contract: string | null;
  addrKind: string;
}

/**
 * One transaction a step asks the wallet to send.
 */
export interface LandedStepTransaction {
  from?: string;
  to: string;
  data?: string;
  value?: string;
  chainId: number;
}

/**
 * One item of a step, as some providers return them.
 */
export interface LandedStepItem {
  status?: string;
  data: LandedStepTransaction;
}

/**
 * A step of an executable quote. Either carries its transaction in `data` or a list of `items`.
 */
export interface LandedStep {
  id?: string;
  kind: string;
  description?: string;
  status?: string;
  data?: LandedStepTransaction;
  items?: LandedStepItem[];
}

/**
 * One provider's price, from `POST /swap/quotes`.
 */
export interface LandedQuote {
  provider: string;
  from: string;
  to: string;
  amountIn: number;
  amountOut: number;
  minAmountOut: number | null;
  amountInExact?: string;
  allInBps: number | null;
  costBps?: number | null;
  originGasUsd?: number | null;
  timeEstimateSec?: number | null;
  executable: boolean;
  execution?: "sign_steps" | "send_to_address";
  steps?: LandedStep[];
  depositAddress?: string;
  depositMemo?: string | null;
  trackingId?: string;
  deadline?: string | null;
  via?: { asset: string; provider: string };
}

/**
 * The result of `POST /swap/quotes`.
 */
export interface LandedQuoteResult {
  quotes: LandedQuote[];
  errors: { provider: string; message?: string; reason?: string }[];
  best: LandedQuote | null;
  warnings?: string[];
}

/**
 * A swap order, from `POST /swap/orders` and `GET /swap/orders/{id}`.
 */
export interface LandedOrder {
  orderId: string;
  provider: string;
  from: string;
  to: string;
  amountIn: number | null;
  amountInExact: string | null;
  amountOut: number | null;
  minAmountOut: number | null;
  depositAddress: string;
  depositMemo: string | null;
  recipient: string;
  refundTo: string;
  state: string;
  final: boolean;
  originTxs: string[];
  destinationTxs: string[];
  deliveredOut: number | null;
  refunded: number | null;
  deadline: string | null;
}

/**
 * A swap's progress, from `GET /swap/status`.
 */
export interface LandedStatus {
  provider: string;
  id: string;
  state: string;
  final: boolean;
  providerStatus: string | null;
  originTxs: string[];
  destinationTxs: string[];
  received?: { amountIn: number | null; amountOut: number | null; refunded: number | null };
}
