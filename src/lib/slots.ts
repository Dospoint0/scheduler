/**
 * Pure time arithmetic for the Mon..Sun availability board.
 *
 * Availability is stored against a repeating week that carries no calendar
 * date. A run is placed on that week as minutes from Monday 00:00 UTC,
 * `dayIndex * 1440 + startMinute - offsetMinutes`, using the UTC offset that
 * was in effect for the participant when they voted. Adding a viewer's own
 * offset re-projects the same instant into that viewer's local week, so a
 * participant one hour ahead who marks Monday 22:00 lights up Monday 21:00 for
 * a viewer one hour behind.
 *
 * A repeating week has no date to resolve an offset against, so offsets are
 * sampled from the current date and every run stays pinned to the offset it
 * was published under. A later DST change or move therefore never rewrites
 * availability that someone already entered.
 */

export const MINUTES_PER_DAY = 1440;
export const DAYS_PER_WEEK = 7;
/** The finest chunk a bar can be split into. */
export const MIN_SEGMENT_MINUTES = 30;

/**
 * How one day is stacked into bars, and how far each bar subdivides.
 *
 * `splitChain` maps a segment length to the number of equal pieces a split
 * makes, so a length the chain does not mention is already as fine as it goes.
 * Every day starts at local midnight and both layouts bottom out at 30 minutes;
 * the narrow one stacks more, shorter bars so the finest piece keeps a usable
 * width on a phone.
 */
export interface BarLayout {
  /** Length of every bar in the stack. */
  barMinutes: number;
  /** Bars stacked per day, counting from local midnight. */
  barsPerDay: number;
  splitChain: Readonly<Record<number, number>>;
}

/** 4 rows of 6 h → 2 × 3 h → 3 × 1 h → 2 × 30 min. */
export const WIDE_LAYOUT: BarLayout = {
  barMinutes: 360,
  barsPerDay: 4,
  splitChain: { 360: 2, 180: 3, 60: 2 },
};

/** 6 rows of 4 h → 2 × 2 h → 2 × 1 h → 2 × 30 min. */
export const COMPACT_LAYOUT: BarLayout = {
  barMinutes: 240,
  barsPerDay: 6,
  splitChain: { 240: 2, 120: 2, 60: 2 },
};

/** Every bar edge in a layout, as minutes from local midnight. */
export function barEdges(layout: BarLayout): number[] {
  return Array.from({ length: layout.barsPerDay + 1 }, (_, index) => index * layout.barMinutes);
}

export const DAY_NAMES = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

/** A contiguous run of available time, in minutes from local midnight. */
export interface Segment {
  startMinute: number;
  durationMinutes: number;
}

/** A half-open interval `[startMinute, endMinute)` within one local day. */
export interface Range {
  startMinute: number;
  endMinute: number;
}

/** A run after projection into a viewer's local week. */
export interface LocalRange extends Range {
  dayIndex: number;
}

/** Euclidean modulo, so negative instants before Monday 00:00 UTC wrap correctly. */
export function modulo(value: number, modulus: number): number {
  return ((value % modulus) + modulus) % modulus;
}

/** The device's current UTC offset in minutes, east positive. */
export function currentOffsetMinutes(date: Date = new Date()): number {
  return -date.getTimezoneOffset();
}

/** Places a local wall-clock time on the shared reference week. */
export function weekMinute(dayIndex: number, startMinute: number, offsetMinutes: number): number {
  return dayIndex * MINUTES_PER_DAY + startMinute - offsetMinutes;
}

/** Re-projects a reference-week instant into a viewer's local weekday and minute. */
export function projectWeekMinute(
  referenceMinute: number,
  viewerOffsetMinutes: number
): { dayIndex: number; startMinute: number } {
  const localMinute = referenceMinute + viewerOffsetMinutes;
  return {
    dayIndex: modulo(Math.floor(localMinute / MINUTES_PER_DAY), DAYS_PER_WEEK),
    startMinute: modulo(localMinute, MINUTES_PER_DAY),
  };
}

/**
 * Projects one run into the viewer's week, splitting it when it straddles the
 * viewer's local midnight so every returned range stays inside a single day.
 */
export function projectRun(
  dayIndex: number,
  startMinute: number,
  durationMinutes: number,
  offsetMinutes: number,
  viewerOffsetMinutes: number
): LocalRange[] {
  const startReference = weekMinute(dayIndex, startMinute, offsetMinutes);
  const endReference = startReference + durationMinutes;
  const projected: LocalRange[] = [];

  let cursor = startReference;
  while (cursor < endReference) {
    const { dayIndex: localDay, startMinute: localStart } = projectWeekMinute(cursor, viewerOffsetMinutes);
    const length = Math.min(endReference - cursor, MINUTES_PER_DAY - localStart);
    projected.push({ dayIndex: localDay, startMinute: localStart, endMinute: localStart + length });
    cursor += length;
  }

  return projected;
}

/** Clips to the day, drops empty intervals, sorts, and merges touching or overlapping ones. */
export function normalizeRanges(ranges: readonly Range[]): Range[] {
  const clipped = ranges
    .map((range) => ({
      startMinute: Math.max(0, Math.min(MINUTES_PER_DAY, range.startMinute)),
      endMinute: Math.max(0, Math.min(MINUTES_PER_DAY, range.endMinute)),
    }))
    .filter((range) => range.endMinute > range.startMinute)
    .sort((left, right) => left.startMinute - right.startMinute);

  const merged: Range[] = [];
  for (const range of clipped) {
    const previous = merged[merged.length - 1];
    if (previous && range.startMinute <= previous.endMinute) {
      previous.endMinute = Math.max(previous.endMinute, range.endMinute);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

export function rangesFromSegments(segments: readonly Segment[]): Range[] {
  return normalizeRanges(
    segments.map((segment) => ({
      startMinute: segment.startMinute,
      endMinute: segment.startMinute + segment.durationMinutes,
    }))
  );
}

export function segmentsFromRanges(ranges: readonly Range[]): Segment[] {
  return normalizeRanges(ranges).map((range) => ({
    startMinute: range.startMinute,
    durationMinutes: range.endMinute - range.startMinute,
  }));
}

/** True when `[startMinute, endMinute)` is fully covered by the runs. */
export function rangeCovered(ranges: readonly Range[], startMinute: number, endMinute: number): boolean {
  return ranges.some((range) => range.startMinute <= startMinute && range.endMinute >= endMinute);
}

export function addRange(ranges: readonly Range[], startMinute: number, endMinute: number): Range[] {
  return normalizeRanges([...ranges, { startMinute, endMinute }]);
}

export function subtractRange(ranges: readonly Range[], startMinute: number, endMinute: number): Range[] {
  const remaining: Range[] = [];
  for (const range of normalizeRanges(ranges)) {
    if (range.endMinute <= startMinute || range.startMinute >= endMinute) {
      remaining.push(range);
      continue;
    }
    if (range.startMinute < startMinute) {
      remaining.push({ startMinute: range.startMinute, endMinute: startMinute });
    }
    if (range.endMinute > endMinute) {
      remaining.push({ startMinute: endMinute, endMinute: range.endMinute });
    }
  }
  return normalizeRanges(remaining);
}

/** The parts of `ranges` that fall inside `within`, clipped and normalized. */
export function intersectRanges(ranges: readonly Range[], within: Range): Range[] {
  return normalizeRanges(
    ranges
      .filter((range) => range.endMinute > within.startMinute && range.startMinute < within.endMinute)
      .map((range) => ({
        startMinute: Math.max(range.startMinute, within.startMinute),
        endMinute: Math.min(range.endMinute, within.endMinute),
      }))
  );
}

/**
 * How many pieces a segment of this length breaks into when split, or `null`
 * once it is already at the 30-minute floor or is not on the layout's chain.
 */
export function splitFactor(lengthMinutes: number, layout: BarLayout): number | null {
  return layout.splitChain[lengthMinutes] ?? null;
}

/** Interior cut positions introduced by splitting `[startMinute, endMinute)`. */
export function subdivisionPoints(
  startMinute: number,
  endMinute: number,
  layout: BarLayout
): number[] {
  const factor = splitFactor(endMinute - startMinute, layout);
  if (factor === null) return [];
  const step = (endMinute - startMinute) / factor;
  const points: number[] = [];
  for (let index = 1; index < factor; index += 1) {
    points.push(startMinute + index * step);
  }
  return points;
}

/** Whole-minute, in-day, de-duplicated cut positions. */
export function normalizeCuts(cuts: readonly number[]): number[] {
  const unique = new Set<number>();
  for (const cut of cuts) {
    if (!Number.isFinite(cut)) continue;
    const minute = Math.round(cut);
    if (minute > 0 && minute < MINUTES_PER_DAY) unique.add(minute);
  }
  return [...unique].sort((left, right) => left - right);
}

/** Whole minutes clipped to the day, de-duplicated and sorted. */
export function sortBoundaries(values: readonly number[]): number[] {
  const unique = new Set<number>();
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    unique.add(Math.max(0, Math.min(MINUTES_PER_DAY, Math.round(value))));
  }
  return [...unique].sort((left, right) => left - right);
}

/** Sorted, de-duplicated boundaries spanning the whole day. */
export function boundariesFor(cuts: readonly number[], extra: readonly number[]): number[] {
  return sortBoundaries([0, MINUTES_PER_DAY, ...normalizeCuts(cuts), ...extra]);
}

/**
 * Consecutive boundary pairs, i.e. the segments between them. Boundaries are
 * used exactly as given, so a caller can restrict the result to a sub-interval
 * of the day by passing only that interval's edges.
 */
export function rangesBetween(boundaries: readonly number[]): Range[] {
  const sorted = sortBoundaries(boundaries);
  const ranges: Range[] = [];
  for (let index = 0; index < sorted.length - 1; index += 1) {
    const startMinute = sorted[index];
    const endMinute = sorted[index + 1];
    if (endMinute > startMinute) ranges.push({ startMinute, endMinute });
  }
  return ranges;
}

/**
 * Five anchors on the ramp, as `[hue, saturation, lightness]`. Hues are spread
 * by hand rather than interpolated as raw channels so every quarter of the
 * range lands on a colour that reads on its own: red, orange, amber, lime,
 * green. Between anchors the channels are interpolated in HSL, which keeps the
 * middle legible instead of blending the ends through brown.
 */
const COLOUR_STOPS: ReadonlyArray<{ at: number; channels: readonly [number, number, number] }> = [
  { at: 0, channels: [10, 51, 48] },
  { at: 0.25, channels: [27, 65, 49] },
  { at: 0.5, channels: [43, 74, 53] },
  { at: 0.75, channels: [105, 28, 49] },
  { at: 1, channels: [165, 46, 38] },
];

/** Colour for an availability ratio, snapping exactly onto each anchor. */
export function availabilityColor(availableRatio: number): string {
  const ratio = Math.max(0, Math.min(1, Number.isFinite(availableRatio) ? availableRatio : 0));

  let upper = 1;
  while (upper < COLOUR_STOPS.length - 1 && ratio > COLOUR_STOPS[upper].at) upper += 1;

  const from = COLOUR_STOPS[upper - 1];
  const to = COLOUR_STOPS[upper];
  const span = to.at - from.at;
  const step = span === 0 ? 0 : (ratio - from.at) / span;
  const channel = (index: number) =>
    Math.round(from.channels[index] + (to.channels[index] - from.channels[index]) * step);

  return `hsl(${channel(0)} ${channel(1)}% ${channel(2)}%)`;
}

/** The ratios the ramp is anchored on, for legends and checks. */
export const COLOUR_STOP_RATIOS = COLOUR_STOPS.map((stop) => stop.at);

/** `0` → `00:00`, `1440` → `24:00`. */
export function formatClock(minuteOfDay: number): string {
  const minute = Math.max(0, Math.min(MINUTES_PER_DAY, Math.round(minuteOfDay)));
  const hours = Math.floor(minute / 60);
  const minutes = minute % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

export function formatRange(range: Range): string {
  return `${formatClock(range.startMinute)}–${formatClock(range.endMinute)}`;
}

/** `90` → `1 hour 30 minutes`, matching the duration wording on the landing page. */
export function formatDurationLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  if (minutes % MINUTES_PER_DAY === 0) {
    const days = minutes / MINUTES_PER_DAY;
    return days === 1 ? '1 day' : `${days} days`;
  }
  if (minutes >= MINUTES_PER_DAY) {
    const days = Math.floor(minutes / MINUTES_PER_DAY);
    const dayLabel = days === 1 ? '1 day' : `${days} days`;
    const remainingHours = (minutes % MINUTES_PER_DAY) / 60;
    return remainingHours === 0 ? dayLabel : `${dayLabel} ${remainingHours} hours`;
  }
  const hours = minutes / 60;
  return hours === 1 ? '1 hour' : `${hours} hours`;
}
