/**
 * Base URL for the Keptvow API
 */
export const KEPTVOW_BASE_URL = "https://keptvow.com";

/**
 * How long to wait for Keptvow before giving up, in milliseconds
 */
export const KEPTVOW_TIMEOUT_MS = 15_000;

/**
 * The largest answer read from Keptvow, in bytes: anything bigger is refused before it is parsed
 */
export const KEPTVOW_MAX_RESPONSE_BYTES = 256 * 1024;

/**
 * The most of any one text field of an answer that is passed on to the agent, in characters
 */
export const KEPTVOW_MAX_TEXT_LENGTH = 1_000;
