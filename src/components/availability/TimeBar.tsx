import { useEffect, useRef, useState } from 'react';

import type { BarModel, LocalSegment, Strip } from '@/lib/board';
import { participantName } from '@/lib/participants';
import { type Range, availabilityColor, formatRange } from '@/lib/slots';

/**
 * A single click marks the viewer available and a double click splits the bar,
 * so the single-click action waits briefly to see whether a second click
 * arrives. Long-pressing does the splitting on touch, where there is no double
 * click; a press that fires the split suppresses the click that follows it.
 */
const SINGLE_CLICK_DELAY_MS = 220;
const LONG_PRESS_DELAY_MS = 450;
const LONG_PRESS_MOVE_TOLERANCE_PX = 8;

/**
 * A seat in the session buys the hover lift and the focus ring. Without one the
 * block is inert — but it still brightens nobody, so the only cue is the cursor.
 */
const BLOCK_CLASSES = {
  interactive:
    'transition-[filter,transform] duration-150 ease-out hover:z-10 hover:scale-y-125 hover:brightness-125 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-foreground/90',
  readOnly: 'cursor-not-allowed',
} as const;

/** Where a band sits inside its bar, as a percentage from the bar's left edge. */
function bandOffset(strip: Strip, barStartMinute: number, barSpan: number): number {
  return barSpan === 0 ? 0 : ((strip.startMinute - barStartMinute) / barSpan) * 100;
}

/** `1 of 3 free`, or `0–2 of 3 free` when the segment's colour bands disagree. */
function coverageLabel(segment: LocalSegment, responderCount: number): string {
  if (responderCount === 0) return 'nobody has responded yet';

  const counts = segment.strips.map((strip) => strip.availableCount);
  const lowest = counts.length > 0 ? Math.min(...counts) : 0;
  const highest = counts.length > 0 ? Math.max(...counts) : 0;
  return lowest === highest
    ? `${lowest} of ${responderCount} free`
    : `${lowest}–${highest} of ${responderCount} free`;
}

/**
 * Which side of a band's tally to name. The list stays short by always naming
 * the smaller group: everyone who is free while that is the minority, and the
 * few who are not once most people are.
 */
function bandTally(strip: Strip, responderCount: number): { note: string; identities: string[] } {
  if (responderCount === 0) return { note: 'nobody has answered yet', identities: [] };

  const voters = strip.availableIdentities;
  const absent = strip.unavailableIdentities;

  if (absent.length === 0) return { note: 'everyone is free', identities: [] };
  if (voters.length === 0) return { note: 'nobody is free here', identities: [] };

  return voters.length <= absent.length
    ? { note: 'free', identities: voters }
    : { note: 'not free', identities: absent };
}

/**
 * One colour band inside a segment.
 *
 * It is a rendering detail, never a target: the click belongs to the segment,
 * so an edge another participant published can tint the bar without becoming a
 * block the viewer never split. It stays flush with its neighbours, which is
 * what keeps someone else's finer granularity from adding gaps to this layout.
 */
function StripBand({
  strip,
  segment,
  onHoverBand,
}: {
  strip: Strip;
  segment: LocalSegment;
  onHoverBand: (band: HoveredBand | null) => void;
}) {
  return (
    <span
      aria-hidden='true'
      className='h-full min-w-0 transition-[background-color] duration-200 ease-out'
      style={{
        flexGrow: strip.endMinute - strip.startMinute,
        flexBasis: 0,
        backgroundColor: availabilityColor(strip.availableRatio),
      }}
      onPointerEnter={(event) => {
        // Touch has no hover, and a tap should not leave a tooltip behind.
        if (event.pointerType !== 'mouse') return;
        onHoverBand({
          segmentStartMinute: segment.startMinute,
          stripStartMinute: strip.startMinute,
        });
      }}
    />
  );
}

/**
 * What the viewer themselves voted for, drawn over the colour bands: the same
 * ring the block used to show on hover, now meaning "you picked this" — 2px,
 * drawn just inside the edge, in the theme's foreground colour. The blended
 * colour cannot show it, because a green block looks the same whether the
 * viewer is part of the consensus or not.
 */
function AcceptedMarker({ range, segment }: { range: Range; segment: LocalSegment }) {
  const span = segment.endMinute - segment.startMinute;
  const left = span === 0 ? 0 : ((range.startMinute - segment.startMinute) / span) * 100;
  const width = span === 0 ? 0 : ((range.endMinute - range.startMinute) / span) * 100;

  return (
    <span
      aria-hidden='true'
      className='pointer-events-none absolute inset-y-0 outline-2 outline-offset-[-2px] outline-foreground/90'
      style={{ left: `${left}%`, width: `${width}%` }}
    />
  );
}

/** The names behind one band's colour, shown while the pointer rests on it. */
function BandTooltip({
  strip,
  barStartMinute,
  barSpan,
  responderCount,
  viewerIdentity,
  names,
}: {
  strip: Strip;
  barStartMinute: number;
  barSpan: number;
  responderCount: number;
  viewerIdentity: string | null;
  names: ReadonlyMap<string, string>;
}) {
  const { note, identities } = bandTally(strip, responderCount);
  const offset = bandOffset(strip, barStartMinute, barSpan);
  // Keep the card inside the bar's edges: centre it in the middle, otherwise
  // hang it off whichever end it is nearest.
  const anchor = offset < 12 ? 'left-0' : offset > 88 ? 'right-0' : '-translate-x-1/2';

  return (
    <div
      role='tooltip'
      className={`pointer-events-none absolute bottom-full z-30 mb-1.5 min-w-max rounded-md border border-border bg-popover px-2.5 py-1.5 text-[11px] leading-snug text-popover-foreground shadow-md ${anchor}`}
      style={anchor === '-translate-x-1/2' ? { left: `${offset}%` } : undefined}
    >
      <div className='font-medium tabular-nums'>
        {formatRange(strip)} · {note}
      </div>
      {identities.length > 0 ? (
        <ul className='mt-0.5 flex flex-col gap-y-px'>
          {identities.map((identity) => (
            <li key={identity} className='text-muted-foreground'>
              {names.get(identity) ?? participantName(identity)}
              {identity === viewerIdentity ? <span className='text-foreground'> (you)</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

interface HoveredBand {
  segmentStartMinute: number;
  stripStartMinute: number;
}

interface SegmentButtonProps {
  segment: LocalSegment;
  responderCount: number;
  interactive: boolean;
  onHoverBand: (band: HoveredBand | null) => void;
  onToggle: (startMinute: number, endMinute: number) => void;
  onSplit: (startMinute: number, endMinute: number) => void;
}

/**
 * One clickable block: a stretch of the day the viewer can mark free or busy.
 * Its extent is decided only by the layout's fixed bar edges and the viewer's
 * own splits, so what a click toggles never depends on anyone else's edits.
 *
 * Without a seat in the session the block still shows its colours and still
 * answers the pointer with names, but nothing it does changes the database.
 */
function SegmentButton({
  segment,
  responderCount,
  interactive,
  onHoverBand,
  onToggle,
  onSplit,
}: SegmentButtonProps) {
  const clickTimer = useRef<number | null>(null);
  const pressTimer = useRef<number | null>(null);
  const pressOrigin = useRef<{ x: number; y: number } | null>(null);
  const longPressFired = useRef(false);

  const clearClickTimer = () => {
    if (clickTimer.current !== null) {
      window.clearTimeout(clickTimer.current);
      clickTimer.current = null;
    }
  };

  const clearPressTimer = () => {
    if (pressTimer.current !== null) {
      window.clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
    pressOrigin.current = null;
  };

  useEffect(() => () => {
    clearClickTimer();
    clearPressTimer();
  }, []);

  return (
    <button
      type='button'
      data-segment={`${segment.startMinute}-${segment.endMinute}`}
      data-accepted={segment.fullyAccepted ? 'true' : undefined}
      aria-label={`${formatRange(segment)}, ${coverageLabel(segment, responderCount)}${segment.fullyAccepted ? ', you picked this block' : ''}`}
      aria-disabled={interactive ? undefined : true}
      tabIndex={interactive ? undefined : -1}
      className={`relative flex h-full min-w-0 overflow-hidden rounded-[3px] p-0 ${interactive ? BLOCK_CLASSES.interactive : BLOCK_CLASSES.readOnly}`}
      style={{ flexGrow: segment.endMinute - segment.startMinute, flexBasis: 0 }}
      onClick={(event) => {
        if (!interactive) return;
        if (longPressFired.current) {
          longPressFired.current = false;
          return;
        }
        // The second click of a double click is handled by onDoubleClick.
        if (event.detail > 1) return;

        const { startMinute, endMinute } = segment;
        clearClickTimer();
        clickTimer.current = window.setTimeout(() => {
          clickTimer.current = null;
          onToggle(startMinute, endMinute);
        }, SINGLE_CLICK_DELAY_MS);
      }}
      onDoubleClick={() => {
        if (!interactive) return;
        clearClickTimer();
        onSplit(segment.startMinute, segment.endMinute);
      }}
      onPointerDown={(event) => {
        if (!interactive || event.pointerType === 'mouse') return;
        pressOrigin.current = { x: event.clientX, y: event.clientY };
        longPressFired.current = false;
        pressTimer.current = window.setTimeout(() => {
          pressTimer.current = null;
          longPressFired.current = true;
          onSplit(segment.startMinute, segment.endMinute);
        }, LONG_PRESS_DELAY_MS);
      }}
      onPointerMove={(event) => {
        const origin = pressOrigin.current;
        if (!origin) return;
        const travelled = Math.hypot(event.clientX - origin.x, event.clientY - origin.y);
        if (travelled > LONG_PRESS_MOVE_TOLERANCE_PX) clearPressTimer();
      }}
      onPointerUp={clearPressTimer}
      onPointerCancel={clearPressTimer}
      onPointerLeave={() => {
        clearPressTimer();
        onHoverBand(null);
      }}
      onKeyDown={(event) => {
        if (!interactive) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        onToggle(segment.startMinute, segment.endMinute);
      }}
    >
      {segment.strips.map((strip) => (
        <StripBand
          key={`${strip.startMinute}-${strip.endMinute}`}
          strip={strip}
          segment={segment}
          onHoverBand={onHoverBand}
        />
      ))}
      {segment.accepted.map((range) => (
        <AcceptedMarker
          key={`${range.startMinute}-${range.endMinute}`}
          range={range}
          segment={segment}
        />
      ))}
    </button>
  );
}

interface TimeBarProps {
  bar: BarModel;
  responderCount: number;
  viewerIdentity: string | null;
  /** Identity → display name, for the hover list. */
  names: ReadonlyMap<string, string>;
  /** False when the viewer holds no seat in the session. */
  interactive: boolean;
  onToggle: (startMinute: number, endMinute: number) => void;
  onSplit: (startMinute: number, endMinute: number) => void;
}

/**
 * One bar of the day's stack. Gaps separate the viewer's own split segments;
 * the flush colour bands inside a segment come from every participant's
 * published runs, so a finer granularity someone else chose is visible without
 * adding gaps and without becoming a separate thing to click.
 */
export function TimeBar({
  bar,
  responderCount,
  viewerIdentity,
  names,
  interactive,
  onToggle,
  onSplit,
}: TimeBarProps) {
  const [hovered, setHovered] = useState<HoveredBand | null>(null);
  const barSpan = bar.endMinute - bar.startMinute;

  // Resolve the hovered band against the current model, so a click that
  // repaints the bar cannot leave a stale tally on screen.
  const hoveredSegment = hovered
    ? bar.segments.find((segment) => segment.startMinute === hovered.segmentStartMinute)
    : undefined;
  const hoveredStrip = hoveredSegment?.strips.find(
    (strip) => strip.startMinute === hovered?.stripStartMinute
  );

  return (
    <div className='relative flex h-8 w-full gap-[2px]'>
      {bar.segments.map((segment) => (
        <SegmentButton
          key={segment.startMinute}
          segment={segment}
          responderCount={responderCount}
          interactive={interactive}
          onHoverBand={setHovered}
          onToggle={onToggle}
          onSplit={onSplit}
        />
      ))}
      {hoveredStrip ? (
        <BandTooltip
          strip={hoveredStrip}
          barStartMinute={bar.startMinute}
          barSpan={barSpan}
          responderCount={responderCount}
          viewerIdentity={viewerIdentity}
          names={names}
        />
      ) : null}
    </div>
  );
}
