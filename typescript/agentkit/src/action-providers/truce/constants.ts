export const TRUCE_BASE_URL = "https://trucehq.com";

/** Opening and answering wait for the mediator, so the limit is generous. */
export const TRUCE_TIMEOUT_MS = 60_000;

/** A dispute or receipt is a few kilobytes; anything larger is refused. */
export const TRUCE_MAX_RESPONSE_BYTES = 64 * 1024;
