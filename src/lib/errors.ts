/**
 * How the app talks about a server that has run out of room.
 *
 * The module refuses work for several different capacity reasons — a limit on
 * one person, a limit on the whole database, a busy moment — and answers every
 * one of them with the same sentence. That is deliberate: a caller should not
 * be able to tell which limit they hit, or even that a limit was involved
 * rather than an outage. The module log keeps the reason; the user gets this.
 */

/** Must match `SERVICE_UNAVAILABLE_MESSAGE` in `spacetimedb/src/index.ts`. */
export const SERVICE_UNAVAILABLE_MESSAGE =
  'Server is temporarily unavailable. Please try again later.';

/**
 * The stable part of that message. SpacetimeDB may wrap the server's text, so
 * the check looks for the phrase rather than comparing the whole string.
 */
const SERVICE_UNAVAILABLE_MARKER = 'temporarily unavailable';

/**
 * Whether a rejected call failed because the server is at capacity, rather than
 * because of something the caller did or a session that ended.
 */
export function isServiceUnavailable(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return text.includes(SERVICE_UNAVAILABLE_MARKER);
}
