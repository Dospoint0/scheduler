/**
 * Display names for the identities that answered.
 *
 * A SpacetimeDB identity is a 64-character hex string, which is useless in a
 * list of who is free. Names are derived from the identity itself rather than
 * stored, so every client shows the same person the same name with no table, no
 * reducer and no round trip, and a name never changes when someone reloads or
 * opens the link on another device.
 */

import { adjectives, animals, uniqueNamesGenerator } from 'unique-names-generator';

const cache = new Map<string, string>();

/** `9f2c…` → `Brave Otter`, the same on every client for the same identity. */
export function participantName(identity: string): string {
  const cached = cache.get(identity);
  if (cached !== undefined) return cached;

  const name = uniqueNamesGenerator({
    dictionaries: [adjectives, animals],
    separator: ' ',
    style: 'capital',
    seed: identity,
  });

  cache.set(identity, name);
  return name;
}
