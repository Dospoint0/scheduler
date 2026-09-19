/**
 * The session around an event: who is in it, what they are called, and whether
 * there is room for one more.
 *
 * The module owns all of this — presence lives in its `session_connection`
 * table and the cap is enforced in `joinSession`. What follows only turns those
 * rows into something the header and the organiser's menu can render.
 */

import { participantName } from './participants';

/** Mirrors the module's cap. The server is the authority; this is for display. */
export const MAX_CONCURRENT = 12;

export interface ParticipantLike {
  identity: string;
  /** The name the user typed, or `''` to fall back to the derived one. */
  name: string;
}

export interface RosterEntry {
  identity: string;
  /** Resolved name: typed if there is one, derived from the identity otherwise. */
  name: string;
  online: boolean;
  isCreator: boolean;
  isMe: boolean;
}

/** The name to render for an identity: typed if set, otherwise derived. */
export function displayName(identity: string, custom?: string): string {
  const trimmed = custom?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : participantName(identity);
}

/** Identity → display name, for every name lookup the board needs. */
export function nameMap(participants: readonly ParticipantLike[]): Map<string, string> {
  return new Map(participants.map((row) => [row.identity, displayName(row.identity, row.name)]));
}

/**
 * Everyone in the session, connected first, then alphabetically. Presence is
 * per connection upstream, so a person with two tabs still appears once.
 */
export function buildRoster(
  participants: readonly ParticipantLike[],
  onlineIdentities: ReadonlySet<string>,
  creatorIdentity: string | null,
  viewerIdentity: string | null
): RosterEntry[] {
  return participants
    .map((row) => ({
      identity: row.identity,
      name: displayName(row.identity, row.name),
      online: onlineIdentities.has(row.identity),
      isCreator: row.identity === creatorIdentity,
      isMe: row.identity === viewerIdentity,
    }))
    .sort((left, right) => {
      if (left.online !== right.online) return left.online ? -1 : 1;
      return left.name.localeCompare(right.name);
    });
}

/**
 * Two people may pick the same name, and removing the wrong one is not
 * recoverable, so duplicates get a short identity tag.
 */
export function disambiguate(entries: readonly RosterEntry[]): RosterEntry[] {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.name, (counts.get(entry.name) ?? 0) + 1);

  return entries.map((entry) =>
    (counts.get(entry.name) ?? 0) > 1
      ? { ...entry, name: `${entry.name} ·${entry.identity.slice(0, 4)}` }
      : entry
  );
}
