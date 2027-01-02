import { z } from "zod";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Configuration options for WeatherMarketsActionProvider.
 */
export interface WeatherMarketsConfig {
  /**
   * Base URL of the x402 Weather Agent API.
   * Default: https://x402-weather-agent.onrender.com (or WEATHER_MARKETS_BASE_URL env var)
   */
  baseUrl?: string;

  /**
   * Maximum payment per paid request in whole USDC. Paid actions refuse to sign anything above it.
   * Default: 0.05 (or WEATHER_MARKETS_MAX_PAYMENT_USDC env var)
   */
  maxPaymentUsdc?: number;

  /**
   * Address the paid actions are allowed to pay. Payment requirements naming any other
   * recipient are refused. Default: the x402 Weather Agent's address.
   */
  payTo?: string;
}

/**
 * Input schema for listing today's temperature markets with their settlement facts.
 */
export const GetTodaysTemperatureMarketsSchema = z
  .object({
    maxHoursLeft: z
      .number()
      .positive()
      .nullable()
      .describe(
        "Only return markets with at most this many hours left in the station's local day, e.g. 3. Null for all markets.",
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(60)
      .nullable()
      .describe("Maximum number of markets to return (1-60). Null for 20."),
  })
  .strict()
  .describe("Instructions for listing today's Polymarket highest-temperature markets");

/**
 * Input schema for one market's settlement status.
 */
export const GetTemperatureMarketSettlementSchema = z
  .object({
    city: z
      .string()
      .min(1)
      .nullable()
      .describe(
        "City name (e.g. 'London', 'NYC', 'Hong Kong') or settlement station ICAO id (e.g. 'EGLC'). Null when marketId is given.",
      ),
    date: z
      .string()
      .regex(DATE_PATTERN, "date must be YYYY-MM-DD")
      .nullable()
      .describe(
        "Market date as YYYY-MM-DD in the station's local time. Null for the station's local today.",
      ),
    marketId: z
      .string()
      .min(1)
      .nullable()
      .describe(
        "Polymarket event slug, e.g. 'highest-temperature-in-london-on-december-19-2026'. Null when city is given.",
      ),
  })
  .strict()
  .describe("Instructions for getting the settlement status of one temperature market");

/**
 * Input schema for settlement alerts.
 */
export const GetTemperatureSettlementAlertsSchema = z
  .object({
    since: z
      .string()
      .datetime({ offset: true })
      .nullable()
      .describe(
        "ISO 8601 time to return alerts after, e.g. '2026-12-19T20:00:00Z'. Pass the 'until' value of the previous call to poll without gaps. Null for the last hour.",
      ),
  })
  .strict()
  .describe("Instructions for getting temperature-market settlement alerts");

/**
 * Input schema for resolved-market history.
 */
export const GetTemperatureSettlementHistorySchema = z
  .object({
    city: z
      .string()
      .min(1)
      .nullable()
      .describe("City name, e.g. 'London'. Null to not filter by city."),
    date: z
      .string()
      .regex(DATE_PATTERN, "date must be YYYY-MM-DD")
      .nullable()
      .describe("Market date as YYYY-MM-DD. Null to not filter by date."),
  })
  .strict()
  .describe("Instructions for getting resolved temperature-market history");

/**
 * Input schema for listing cities (no parameters).
 */
export const ListTemperatureMarketCitiesSchema = z
  .object({})
  .strict()
  .describe("No parameters required");

/**
 * Input schema for the free two-day weather forecast.
 */
export const GetWeatherForecastSchema = z
  .object({
    city: z
      .string()
      .min(1)
      .nullable()
      .describe(
        "Any city worldwide, optionally with country, e.g. 'Lagos' or 'Paris, FR'. Null when lat/lon are given.",
      ),
    lat: z.number().min(-90).max(90).nullable().describe("Latitude. Null when city is given."),
    lon: z.number().min(-180).max(180).nullable().describe("Longitude. Null when city is given."),
    unit: z
      .enum(["C", "F"])
      .nullable()
      .describe("Temperature unit, 'C' or 'F'. Null for the service default."),
  })
  .strict()
  .describe("Instructions for getting a two-day weather forecast");

/**
 * Input schema for the paid market brief.
 */
export const GetTemperatureMarketBriefSchema = z
  .object({
    city: z
      .string()
      .min(1)
      .describe(
        "One of the cities with a market brief: NYC, Chicago, Miami, Houston, LA, SF, Denver, Seattle, Atlanta, London, Toronto, Paris, Tokyo, Istanbul (station ICAO ids also accepted).",
      ),
  })
  .strict()
  .describe("Instructions for buying a temperature-market brief");

/**
 * Input schema for the paid per-market model signal.
 */
export const GetTemperatureMarketSignalSchema = z
  .object({
    marketId: z
      .string()
      .min(1)
      .describe(
        "Polymarket event slug of an active market in a market-brief city, e.g. 'highest-temperature-in-nyc-on-december-20-2026'.",
      ),
  })
  .strict()
  .describe("Instructions for buying the model-vs-market signal for one temperature market");
