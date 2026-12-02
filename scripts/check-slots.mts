/**
 * Checks for the board arithmetic in `src/lib/slots.ts` and `src/lib/board.ts`.
 *
 * These modules decide where every boundary on the board sits, so they are
 * verified against hand-computed expectations rather than against the board
 * itself. Run with:
 *
 *   node scripts/run-checks.mjs
 */

import assert from 'node:assert/strict';

import {
  COLOUR_STOP_RATIOS,
  COMPACT_LAYOUT,
  MINUTES_PER_DAY,
  WIDE_LAYOUT,
  addRange,
  availabilityColor,
  barEdges,
  boundariesFor,
  formatClock,
  formatDurationLabel,
  intersectRanges,
  normalizeCuts,
  projectRun,
  rangeCovered,
  rangesBetween,
  splitFactor,
  subtractRange,
  subdivisionPoints,
} from '../src/lib/slots.ts';
import { buildBoardModel, type AvailabilityRow } from '../src/lib/board.ts';
import { participantName } from '../src/lib/participants.ts';
import {
  MAX_CONCURRENT,
  buildRoster,
  disambiguate,
  displayName,
  nameMap,
} from '../src/lib/session.ts';

// --- layouts ---------------------------------------------------------------

// Each stack tiles the whole day end to end, with no gap and no overhang.
assert.deepEqual(barEdges(WIDE_LAYOUT), [0, 360, 720, 1080, 1440]);
assert.deepEqual(barEdges(COMPACT_LAYOUT), [0, 240, 480, 720, 960, 1200, 1440]);
assert.equal(WIDE_LAYOUT.barMinutes * WIDE_LAYOUT.barsPerDay, MINUTES_PER_DAY);
assert.equal(COMPACT_LAYOUT.barMinutes * COMPACT_LAYOUT.barsPerDay, MINUTES_PER_DAY);

// --- projecting a run into another viewer's week ---------------------------

// A participant one hour ahead marks Monday 22:00–24:00; a UTC viewer sees 21:00–23:00.
assert.deepEqual(projectRun(0, 1320, 120, 60, 0), [
  { dayIndex: 0, startMinute: 1260, endMinute: 1380 },
]);

// Their Monday 00:30-01:30 straddles the viewer's local midnight, so it lands
// on the last half hour of the viewer's Sunday and the first half hour of Monday.
assert.deepEqual(projectRun(0, 30, 60, 60, 0), [
  { dayIndex: 6, startMinute: 1410, endMinute: 1440 },
  { dayIndex: 0, startMinute: 0, endMinute: 30 },
]);

// A viewer five hours behind sees a Monday 00:00–08:00 run split across their Sunday and Monday.
assert.deepEqual(projectRun(0, 0, 480, 0, -300), [
  { dayIndex: 6, startMinute: 1140, endMinute: 1440 },
  { dayIndex: 0, startMinute: 0, endMinute: 180 },
]);

// Same offset round-trips unchanged.
assert.deepEqual(projectRun(3, 540, 60, -330, -330), [
  { dayIndex: 3, startMinute: 540, endMinute: 600 },
]);

// --- coverage arithmetic ---------------------------------------------------

const morning = [{ startMinute: 480, endMinute: 720 }];
assert.equal(rangeCovered(morning, 480, 720), true);
assert.equal(rangeCovered(morning, 480, 721), false);
assert.equal(rangeCovered(morning, 479, 720), false);
assert.equal(rangeCovered(morning, 481, 720), true);

assert.deepEqual(addRange(morning, 720, 960), [{ startMinute: 480, endMinute: 960 }]);
assert.deepEqual(addRange(morning, 600, 780), [{ startMinute: 480, endMinute: 780 }]);
assert.deepEqual(subtractRange([{ startMinute: 480, endMinute: 960 }], 600, 660), [
  { startMinute: 480, endMinute: 600 },
  { startMinute: 660, endMinute: 960 },
]);
assert.deepEqual(subtractRange(morning, 0, 1440), []);

// Only the part of a pick that falls inside the block is reported.
assert.deepEqual(intersectRanges(morning, { startMinute: 600, endMinute: 900 }), [
  { startMinute: 600, endMinute: 720 },
]);
assert.deepEqual(intersectRanges(morning, { startMinute: 720, endMinute: 900 }), []);
assert.deepEqual(
  intersectRanges(
    [
      { startMinute: 0, endMinute: 60 },
      { startMinute: 120, endMinute: 180 },
    ],
    { startMinute: 30, endMinute: 150 }
  ),
  [
    { startMinute: 30, endMinute: 60 },
    { startMinute: 120, endMinute: 150 },
  ]
);

// --- the split chains ------------------------------------------------------

// A wide bar is 6 h -> 2 x 3 h, and each 3 h piece -> 3 x 1 h -> 2 x 30 min.
assert.deepEqual(subdivisionPoints(0, 360, WIDE_LAYOUT), [180]);
assert.deepEqual(subdivisionPoints(180, 360, WIDE_LAYOUT), [240, 300]);
assert.deepEqual(subdivisionPoints(240, 300, WIDE_LAYOUT), [270]);
assert.deepEqual(subdivisionPoints(270, 300, WIDE_LAYOUT), []);
assert.equal(splitFactor(120, WIDE_LAYOUT), null, 'a stray 2-hour block is not on the wide chain');

// A narrow bar is 4 h -> 2 x 2 h -> 2 x 1 h -> 2 x 30 min.
assert.deepEqual(subdivisionPoints(0, 240, COMPACT_LAYOUT), [120]);
assert.deepEqual(subdivisionPoints(0, 120, COMPACT_LAYOUT), [60]);
assert.deepEqual(subdivisionPoints(60, 120, COMPACT_LAYOUT), [90]);
assert.deepEqual(subdivisionPoints(90, 120, COMPACT_LAYOUT), []);
assert.equal(splitFactor(180, COMPACT_LAYOUT), null, 'the wide chain has no 3-hour step here');

assert.deepEqual(normalizeCuts([480, 240, 480, 0, 1440, -5, 240.4]), [240, 480]);
assert.deepEqual(rangesBetween(boundariesFor([240], [])), [
  { startMinute: 0, endMinute: 240 },
  { startMinute: 240, endMinute: 1440 },
]);
assert.deepEqual(rangesBetween(boundariesFor([240], barEdges(WIDE_LAYOUT))), [
  { startMinute: 0, endMinute: 240 },
  { startMinute: 240, endMinute: 360 },
  { startMinute: 360, endMinute: 720 },
  { startMinute: 720, endMinute: 1080 },
  { startMinute: 1080, endMinute: 1440 },
]);

// --- colour ramp -----------------------------------------------------------

// Five anchors, each hit exactly, with the ends clamped.
assert.deepEqual(COLOUR_STOP_RATIOS, [0, 0.25, 0.5, 0.75, 1]);
assert.equal(availabilityColor(0), 'hsl(10 51% 48%)');
assert.equal(availabilityColor(0.25), 'hsl(27 65% 49%)');
assert.equal(availabilityColor(0.5), 'hsl(43 74% 53%)');
assert.equal(availabilityColor(0.75), 'hsl(105 28% 49%)');
assert.equal(availabilityColor(1), 'hsl(165 46% 38%)');
assert.equal(availabilityColor(Number.NaN), 'hsl(10 51% 48%)');
assert.equal(availabilityColor(-1), 'hsl(10 51% 48%)');
assert.equal(availabilityColor(2), 'hsl(165 46% 38%)');
// Halfway between the first two anchors.
assert.equal(availabilityColor(0.125), 'hsl(19 58% 49%)');

// --- labels ----------------------------------------------------------------

assert.equal(formatClock(0), '00:00');
assert.equal(formatClock(1440), '24:00');
assert.equal(formatClock(1260), '21:00');
// Wording matches the duration label on the landing page for the same value.
assert.equal(formatDurationLabel(90), '1.5 hours');
assert.equal(formatDurationLabel(1440), '1 day');

// --- board assembly --------------------------------------------------------

const row = (
  identity: string,
  dayIndex: number,
  startMinute: number,
  durationMinutes: number,
  offsetMinutes = 0
): AvailabilityRow => ({ identity, dayIndex, startMinute, durationMinutes, offsetMinutes });

// The default stack is four bars of six hours. One responder free 09:00-10:00
// tints one band inside bar 1 (06:00-12:00); bars nobody touched stay single
// red bands, and no other bar gains a boundary.
const solo = buildBoardModel([row('me', 0, 540, 60)], 0, {}, WIDE_LAYOUT, []);
assert.equal(solo.responderCount, 1);
assert.equal(solo.days[0].bars.length, 4);
assert.deepEqual(
  solo.days[0].bars[0].segments.map((segment) => [segment.startMinute, segment.endMinute]),
  [[0, 360]],
  'a bar with no published runs stays one segment'
);
const soloStrips = (barIndex: number) =>
  solo.days[0].bars[barIndex].segments
    .flatMap((segment) => segment.strips)
    .map((strip) => [strip.startMinute, strip.endMinute, strip.availableRatio]);
assert.deepEqual(soloStrips(0), [[0, 360, 0]]);
assert.deepEqual(soloStrips(1), [
  [360, 540, 0],
  [540, 600, 1],
  [600, 720, 0],
]);
assert.deepEqual(soloStrips(2), [[720, 1080, 0]]);
assert.deepEqual(soloStrips(3), [[1080, 1440, 0]]);

// A narrow viewport stacks six bars of four hours over the very same votes.
const compact = buildBoardModel([row('me', 0, 540, 60)], 0, {}, COMPACT_LAYOUT, []);
assert.equal(compact.days[0].bars.length, 6);
assert.deepEqual(
  compact.days[0].bars[2].segments
    .flatMap((segment) => segment.strips)
    .map((strip) => [strip.startMinute, strip.endMinute, strip.availableRatio]),
  [
    [480, 540, 0],
    [540, 600, 1],
    [600, 720, 0],
  ]
);

// Two responders who are free in different bars: each covered band is exactly
// half available, and no band reaches fully green.
const pair = buildBoardModel([row('me', 0, 540, 60), row('them', 0, 60, 60)], 0, {}, WIDE_LAYOUT, []);
assert.equal(pair.responderCount, 2);
const pairRatios = (barIndex: number) =>
  pair.days[0].bars[barIndex].segments.flatMap((segment) => segment.strips).map((strip) => strip.availableRatio);
assert.deepEqual(pairRatios(0), [0, 0.5, 0]);
assert.deepEqual(pairRatios(1), [0, 0.5, 0]);
assert.deepEqual(pairRatios(2), [0]);
assert.deepEqual(pairRatios(3), [0]);

// Every band names the people behind its colour, and the two lists partition
// the responders.
const pairBands = (barIndex: number) =>
  pair.days[0].bars[barIndex].segments.flatMap((segment) => segment.strips);
assert.deepEqual(
  pairBands(0).map((strip) => [strip.availableIdentities, strip.unavailableIdentities]),
  [
    [[], ['me', 'them']],
    [['them'], ['me']],
    [[], ['me', 'them']],
  ]
);

// --- participant names -----------------------------------------------------

// Same identity, same name everywhere; different identities mostly differ.
assert.match(participantName('9f2c17'), /^[A-Z][a-z]+ [A-Z][a-z]+$/);
assert.equal(participantName('9f2c17'), participantName('9f2c17'));
const sampleNames = ['a1', 'b2', 'c3', 'd4', 'e5'].map(participantName);
assert.ok(new Set(sampleNames).size >= 4, `expected distinct names, got ${sampleNames.join(', ')}`);

// --- session roster --------------------------------------------------------

// A typed name wins; an empty or blank one falls back to the derived name.
assert.equal(displayName('abc', 'Ada'), 'Ada');
assert.equal(displayName('abc', '   '), participantName('abc'));
assert.equal(displayName('abc', undefined), participantName('abc'));

const roster = buildRoster(
  [
    { identity: 'a', name: 'Ada' },
    { identity: 'b', name: 'Bob' },
    { identity: 'c', name: 'Zoe' },
  ],
  new Set(['c']),
  'a',
  'b'
);
assert.deepEqual(
  roster.map((entry) => [entry.identity, entry.online, entry.isCreator, entry.isMe]),
  [
    ['c', true, false, false],
    ['a', false, true, false],
    ['b', false, false, true],
  ],
  'the connected person comes first, then everyone else by name'
);

// Two people who pick the same name have to be told apart before anyone is removed.
const twins = disambiguate([
  { identity: 'aaaa1111', name: 'Ada', online: true, isCreator: false, isMe: false },
  { identity: 'bbbb2222', name: 'Ada', online: false, isCreator: false, isMe: false },
  { identity: 'cccc3333', name: 'Bob', online: false, isCreator: false, isMe: false },
]);
assert.deepEqual(twins.map((entry) => entry.name), ['Ada ·aaaa', 'Ada ·bbbb', 'Bob']);
assert.equal(MAX_CONCURRENT, 12);

const lookup = nameMap([
  { identity: 'a', name: 'Ada' },
  { identity: 'b', name: '  ' },
]);
assert.equal(lookup.get('a'), 'Ada');
assert.equal(lookup.get('b'), participantName('b'));

// A viewer's own splits add gapped segments; another participant's finer runs
// only add bands. Cutting a 6-hour bar in half gives two 3-hour blocks, and
// each of those splits again into three 1-hour blocks.
const splitAndShared = buildBoardModel(
  [row('me', 0, 540, 60), row('them', 0, 0, 30)],
  0,
  { 0: [180] },
  WIDE_LAYOUT,
  []
);
const splitSegments = splitAndShared.days[0].bars[0].segments;
assert.deepEqual(
  splitSegments.map((segment) => [segment.startMinute, segment.endMinute]),
  [
    [0, 180],
    [180, 360],
  ]
);
assert.deepEqual(
  splitSegments.map((segment) => segment.canSplit),
  [true, true],
  'the 3-hour children of a split 6-hour bar split again, into 1-hour pieces'
);
assert.deepEqual(
  splitSegments.flatMap((segment) => segment.strips).map((strip) => [strip.startMinute, strip.endMinute]),
  [
    [0, 30],
    [30, 180],
    [180, 360],
  ],
  "another participant's 30-minute run carves a flush colour band"
);

// The viewer's own picks are reported per block, which is the only way to show
// them: the blended colour cannot say whether the viewer was part of a majority.
const partial = buildBoardModel([row('me', 0, 540, 60)], 0, { 0: [180, 240] }, WIDE_LAYOUT, [
  [{ startMinute: 60, endMinute: 180 }],
]);
const partialSegments = partial.days[0].bars[0].segments;
assert.deepEqual(partialSegments.map((segment) => segment.accepted), [
  [{ startMinute: 60, endMinute: 180 }],
  [],
  [],
]);
assert.deepEqual(partialSegments.map((segment) => segment.fullyAccepted), [false, false, false]);

const whole = buildBoardModel([row('me', 0, 540, 60)], 0, {}, WIDE_LAYOUT, [
  [{ startMinute: 0, endMinute: 360 }],
]);
assert.deepEqual(whole.days[0].bars[0].segments[0].accepted, [{ startMinute: 0, endMinute: 360 }]);
assert.equal(whole.days[0].bars[0].segments[0].fullyAccepted, true);
assert.equal(whole.days[0].bars[1].segments[0].fullyAccepted, false);

// A run published from another offset lands on the viewer's neighbouring day.
const shifted = buildBoardModel([row('them', 0, 30, 60, 60)], 0, {}, WIDE_LAYOUT, []);
assert.equal(shifted.days[6].bars[3].segments.flatMap((segment) => segment.strips).length, 2);
assert.deepEqual(
  shifted.days[6].bars[3].segments.flatMap((segment) => segment.strips).map((strip) => strip.availableRatio),
  [0, 1]
);

console.log('slots + board checks passed');
