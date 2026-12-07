/**
 * Configuration options for the PredictAsiaXActionProvider.
 */
export interface PredictAsiaXActionProviderConfig {
  /**
   * Secret API key (sk_...). Only needed for the account and order actions.
   * Defaults to the PAX_API_KEY environment variable.
   */
  apiKey?: string;

  /**
   * Key id (api_...). When set, private requests are signed with HMAC-SHA256
   * instead of sending the secret as a bearer token.
   * Defaults to the PAX_API_KEY_ID environment variable.
   */
  apiKeyId?: string;

  /**
   * API base URL. Defaults to the PAX_API_URL environment variable, then https://api.predictasiax.com/v1.
   */
  baseUrl?: string;
}

/**
 * One price level of an order book.
 */
export interface PredictAsiaXBookLevel {
  price: string | number;
  size: string | number;
}

/**
 * One point of a market's probability history.
 */
export interface PredictAsiaXPricePoint {
  probability: number;
  time: number;
}
