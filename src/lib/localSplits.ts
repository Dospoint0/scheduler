/**
 * The viewer's own bar splits.
 *
 * Splitting is a per-device zoom, not shared state: it only decides where the
 * gapped segment boundaries sit for the person who made them. Everything is
 * kept in localStorage per event, because the database never needs to know.
 *
 * Splits are kept per layout as well as per weekday. A narrow viewport stacks a
 * different number of bars, and a cut that suited the desktop stack (the
 * 3-hour half of a 6-hour bar) would land inside a 4-hour bar on a phone, where
 * the chain cannot subdivide the leftover. `v2` also drops cuts saved under the
 * old 3 × 8-hour layout, which no longer line up with any bar edge.
 */

import { DAYS_PER_WEEK, MINUTES_PER_DAY, normalizeCuts } from './slots';

/** Cut positions in minutes from local midnight, keyed by weekday index. */
export type DayCuts = Record<number, number[]>;

/** Cuts for every layout the viewer has split, keyed by the layout's bar length. */
export type LocalCuts = Record<number, DayCuts>;

const storageKey = (eventId: string) => `stnw:event:${eventId}:local-cuts:v2`;

function readDays(source: Record<string, unknown>): DayCuts {
  const perDay: DayCuts = {};
  for (const [day, value] of Object.entries(source)) {
    const dayIndex = Number(day);
    if (!Number.isInteger(dayIndex) || dayIndex < 0 || dayIndex >= DAYS_PER_WEEK) continue;
    if (!Array.isArray(value)) continue;

    const minutes = normalizeCuts(
      value.filter((entry): entry is number => typeof entry === 'number')
    );
    if (minutes.length > 0) perDay[dayIndex] = minutes;
  }
  return perDay;
}

export function loadLocalCuts(eventId: string): LocalCuts {
  try {
    const raw = localStorage.getItem(storageKey(eventId));
    if (!raw) return {};

    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};

    const cuts: LocalCuts = {};
    for (const [layoutKey, value] of Object.entries(parsed as Record<string, unknown>)) {
      const barMinutes = Number(layoutKey);
      if (!Number.isInteger(barMinutes) || barMinutes <= 0 || barMinutes > MINUTES_PER_DAY) continue;
      if (typeof value !== 'object' || value === null) continue;

      const perDay = readDays(value as Record<string, unknown>);
      if (Object.keys(perDay).length > 0) cuts[barMinutes] = perDay;
    }
    return cuts;
  } catch {
    // Corrupt or unavailable storage only costs the viewer their zoom level.
    return {};
  }
}

export function saveLocalCuts(eventId: string, cuts: LocalCuts): void {
  try {
    localStorage.setItem(storageKey(eventId), JSON.stringify(cuts));
  } catch {
    // Private browsing or a full quota: splits simply do not survive a reload.
  }
}
