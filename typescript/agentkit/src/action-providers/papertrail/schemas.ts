import { z } from "zod";

/**
 * Action schemas for the PaperTrail action provider.
 */

export const OracleArbSniperSchema = z
  .object({})
  .strip()
  .describe("Instructions for querying Polymarket post-settlement and UMA dispute window arbitrage opportunities");

export const WeatherConsensusSchema = z
  .object({})
  .strip()
  .describe("Instructions for querying numerical weather prediction ensemble (ECMWF, GFS) edge against Polymarket temperature brackets");

export const BreakingResolutionSchema = z
  .object({})
  .strip()
  .describe("Instructions for querying breaking resolution feed for fast settlement discount sweeps");

export const BaseGasOracleSchema = z
  .object({})
  .strip()
  .describe("Instructions for querying real-time Base L2 base fee and priority fee recommendations");
