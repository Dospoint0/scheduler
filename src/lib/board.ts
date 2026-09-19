/**
 * Turns the availability rows of one event into everything the board renders.
 *
 * Segment boundaries come from three sources, and the distinction matters:
 * the layout's fixed bar edges and the viewer's own split cuts produce the
 * gapped, clickable segments; every *published* run edge then subdivides those
 * segments into flush colour strips so one participant's finer granularity is
 * visible to everyone without anyone else's layout growing gaps.
 *
 * The viewer's own picks are tracked separately, as `accepted` sub-ranges, so
 * the board can mark what this device voted for without inferring it from the
 * blended colour.
 */

import {
  type BarLayout,
  DAYS_PER_WEEK,
  type Range,
  barEdges,
  boundariesFor,
  intersectRanges,
  normalizeCuts,
  projectRun,
  rangeCovered,
  rangesBetween,
  sortBoundaries,
  subdivisionPoints,
} from './slots';

export interface AvailabilityRow {
  /** Hex form of the participant's SpacetimeDB identity. */
  identity: string;
  dayIndex: number;
  startMinute: number;
  durationMinutes: number;
  offsetMinutes: number;
}

export interface Strip extends Range {
  availableCount: number;
  /** `availableCount / responderCount`, or 0 while nobody has responded. */
  availableRatio: number;
  /** Identities free for this whole band, sorted so names list in a stable order. */
  availableIdentities: string[];
  /** Identities that answered but are not free for this band. */
  unavailableIdentities: string[];
}

export interface LocalSegment extends Range {
  strips: Strip[];
  canSplit: boolean;
  /** The parts of this segment the viewer's own runs cover. */
  accepted: Range[];
  /** True when the viewer's runs cover the segment end to end. */
  fullyAccepted: boolean;
}

export interface BarModel {
  barIndex: number;
  startMinute: number;
  endMinute: number;
  segments: LocalSegment[];
}

export interface DayModel {
  dayIndex: number;
  bars: BarModel[];
}

export interface BoardModel {
  days: DayModel[];
  responderCount: number;
}

interface ProjectedRun extends Range {
  identity: string;
}

export function buildBoardModel(
  rows: readonly AvailabilityRow[],
  viewerOffsetMinutes: number,
  localCuts: Readonly<Record<number, number[]>>,
  layout: BarLayout,
  acceptedByDay: readonly (readonly Range[])[]
): BoardModel {
  const responders = new Set(rows.map((row) => row.identity));
  const responderIdentities = [...responders].sort();
  const runsByDay: ProjectedRun[][] = Array.from({ length: DAYS_PER_WEEK }, () => []);

  for (const row of rows) {
    for (const projected of projectRun(
      row.dayIndex,
      row.startMinute,
      row.durationMinutes,
      row.offsetMinutes,
      viewerOffsetMinutes
    )) {
      runsByDay[projected.dayIndex].push({
        identity: row.identity,
        startMinute: projected.startMinute,
        endMinute: projected.endMinute,
      });
    }
  }

  const layoutEdges = barEdges(layout);
  const days: DayModel[] = [];

  for (let dayIndex = 0; dayIndex < DAYS_PER_WEEK; dayIndex += 1) {
    const runs = runsByDay[dayIndex];
    const acceptedRanges = acceptedByDay[dayIndex] ?? [];
    const cuts = normalizeCuts(localCuts[dayIndex] ?? []);
    const runEdges = runs.flatMap((run) => [run.startMinute, run.endMinute]);
    const localBoundaries = boundariesFor(cuts, layoutEdges);

    const segments: LocalSegment[] = rangesBetween(localBoundaries).map((segment) => {
      const stripBoundaries = sortBoundaries([
        segment.startMinute,
        segment.endMinute,
        ...runEdges.filter((edge) => edge > segment.startMinute && edge < segment.endMinute),
      ]);

      const strips: Strip[] = rangesBetween(stripBoundaries).map((strip) => {
        const covering = new Set<string>();
        for (const run of runs) {
          if (run.startMinute <= strip.startMinute && run.endMinute >= strip.endMinute) {
            covering.add(run.identity);
          }
        }
        return {
          ...strip,
          availableCount: covering.size,
          availableRatio: responders.size === 0 ? 0 : covering.size / responders.size,
          availableIdentities: [...covering].sort(),
          unavailableIdentities: responderIdentities.filter((identity) => !covering.has(identity)),
        };
      });

      return {
        ...segment,
        strips,
        canSplit: subdivisionPoints(segment.startMinute, segment.endMinute, layout).length > 0,
        accepted: intersectRanges(acceptedRanges, segment),
        fullyAccepted: rangeCovered(acceptedRanges, segment.startMinute, segment.endMinute),
      };
    });

    const bars: BarModel[] = [];
    for (let barIndex = 0; barIndex < layout.barsPerDay; barIndex += 1) {
      const startMinute = barIndex * layout.barMinutes;
      const endMinute = startMinute + layout.barMinutes;
      bars.push({
        barIndex,
        startMinute,
        endMinute,
        segments: segments.filter(
          (segment) => segment.startMinute >= startMinute && segment.startMinute < endMinute
        ),
      });
    }

    days.push({ dayIndex, bars });
  }

  return { days, responderCount: responders.size };
}
