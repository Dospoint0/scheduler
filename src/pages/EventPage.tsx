import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useSpacetimeDB, useTable } from 'spacetimedb/react';

import { DayCard } from '@/components/availability/DayCard';
import { SessionBar } from '@/components/availability/SessionBar';
import { ChatBubble, VoiceTab } from '@/components/MeetingDock';
import { MeetingInk } from '@/components/MeetingInk';
import { MeetingTextChat } from '@/components/MeetingTextChat';
import { MeetingVoiceChat, type VoiceSummary } from '@/components/MeetingVoiceChat';
import { SiteHeader } from '@/components/SiteHeader';
import { Button } from '@/components/ui/button';
import { buildBoardModel, type AvailabilityRow } from '@/lib/board';
import { SERVICE_UNAVAILABLE_MESSAGE, isServiceUnavailable } from '@/lib/errors';
import { loadLocalCuts, saveLocalCuts, type DayCuts, type LocalCuts } from '@/lib/localSplits';
import { participantName } from '@/lib/participants';
import { MAX_CONCURRENT, nameMap } from '@/lib/session';
import {
  COMPACT_LAYOUT,
  DAYS_PER_WEEK,
  WIDE_LAYOUT,
  addRange,
  availabilityColor,
  type BarLayout,
  currentOffsetMinutes,
  formatDurationLabel,
  normalizeCuts,
  normalizeRanges,
  projectRun,
  rangeCovered,
  segmentsFromRanges,
  subdivisionPoints,
  subtractRange,
  type Range,
} from '@/lib/slots';
import { tables, type DbConnection } from '@/module_bindings';

const DAY_INDEXES = Array.from({ length: DAYS_PER_WEEK }, (_, index) => index);
const HISTORY_LIMIT = 50;
/**
 * How long a day ignores incoming rows after the viewer's own write. Rows land
 * a round trip after the click, and without this a second click inside that
 * window would be computed from the pre-click state.
 */
const PENDING_WRITE_GUARD_MS = 5000;
/**
 * Below this width the day is stacked into more, shorter bars, so the finest
 * chunk a bar can be split into stays wide enough to hit with a thumb.
 */
const COMPACT_LAYOUT_QUERY = '(max-width: 640px)';
/**
 * Below this width chat and voice leave the side column: chat becomes a pop-up
 * behind a bubble, and voice moves under the board with a tab pointing at it.
 * Keep in step with the `.board-layout` breakpoint in index.css.
 */
const DOCKED_LAYOUT_QUERY = '(max-width: 1023px)';
const CHAT_PANEL_ID = 'meeting-chat';
const VOICE_PANEL_ID = 'meeting-voice';
const INITIAL_VOICE: VoiceSummary = { kind: 'no-seat', micOn: false, endsAt: null };

/** Every anchor on the colour ramp, spelled out for the legend. */
const LEGEND_STOPS: ReadonlyArray<{ ratio: number; label: string }> = [
  { ratio: 0, label: 'nobody' },
  { ratio: 0.25, label: '25%' },
  { ratio: 0.5, label: 'half' },
  { ratio: 0.75, label: '75%' },
  { ratio: 1, label: 'everyone' },
];

/** Stable identity for a layout the viewer has not split anything on yet. */
const NO_DAY_CUTS: DayCuts = {};

/**
 * Whether this browser holds a seat in the session. Every write needs one, so
 * the board stays read-only for a full session until somebody leaves.
 */
type JoinState = 'waiting' | 'joining' | 'joined' | 'full' | 'kicked' | 'ended';

interface DaySnapshot {
  cuts: number[];
  ranges: Range[];
}

const emptyDays = (): Range[][] => DAY_INDEXES.map(() => []);

const rangesKey = (ranges: readonly Range[]): string =>
  ranges.map((range) => `${range.startMinute}-${range.endMinute}`).join(',');

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export default function EventPage() {
  const { eventId } = useParams<{ eventId: string }>();
  const { isActive, identity, getConnection } = useSpacetimeDB();

  const eventQuery = useMemo(() => tables.event.where((row) => row.id.eq(eventId ?? '')), [eventId]);
  const availabilityQuery = useMemo(
    () => tables.availability.where((row) => row.eventId.eq(eventId ?? '')),
    [eventId]
  );
  const participantQuery = useMemo(
    () => tables.participant.where((row) => row.eventId.eq(eventId ?? '')),
    [eventId]
  );
  const connectionQuery = useMemo(
    () => tables.sessionConnection.where((row) => row.eventId.eq(eventId ?? '')),
    [eventId]
  );

  const [events, eventsReady] = useTable(eventQuery);
  const [rows] = useTable(availabilityQuery);
  const [participants, participantsReady] = useTable(participantQuery);
  const [seats] = useTable(connectionQuery);

  const [viewerOffset] = useState(() => currentOffsetMinutes());
  const [localCuts, setLocalCuts] = useState<LocalCuts>({});
  const [loadedEventId, setLoadedEventId] = useState<string | null>(null);
  const [myRangesByDay, setMyRangesByDay] = useState<Range[][]>(emptyDays);
  const [history, setHistory] = useState<Record<number, DaySnapshot[]>>({});
  const [copied, setCopied] = useState(false);
  const [graceElapsed, setGraceElapsed] = useState(false);
  const [joinState, setJoinState] = useState<JoinState>('waiting');
  const [joinNonce, setJoinNonce] = useState(0);
  /**
   * Set only when a call was refused for a capacity reason. Ordinary failures
   * — a full room, a session that ended, a name that is too long — keep their
   * own explanation and never show this.
   */
  const [unavailable, setUnavailable] = useState(false);
  const [compactViewport, setCompactViewport] = useState(
    () => window.matchMedia(COMPACT_LAYOUT_QUERY).matches
  );

  const [docked, setDocked] = useState(() => window.matchMedia(DOCKED_LAYOUT_QUERY).matches);
  const [chatOpen, setChatOpen] = useState(false);
  /** Other people's messages the viewer has seen; null until the chat first loads. */
  const [seenMessages, setSeenMessages] = useState<number | null>(null);
  /** Other people's messages in the chat; null until the chat has loaded. */
  const [othersMessages, setOthersMessages] = useState<number | null>(null);
  const [voice, setVoice] = useState<VoiceSummary>(INITIAL_VOICE);
  const chatPanelRef = useRef<HTMLDivElement>(null);
  /** On wide screens the ink controls sit at the foot of the side column, clear of the chat. */
  const [inkSlot, setInkSlot] = useState<HTMLDivElement | null>(null);
  const chatBubbleRef = useRef<HTMLButtonElement>(null);

  const layout: BarLayout = compactViewport ? COMPACT_LAYOUT : WIDE_LAYOUT;
  /** The viewer's splits for the stack they are currently looking at. */
  const dayCuts: DayCuts = localCuts[layout.barMinutes] ?? NO_DAY_CUTS;

  const lastSentRef = useRef<Record<number, { key: string; at: number }>>({});
  const sawSelfRef = useRef(false);
  const myIdentity = identity?.toHexString() ?? null;
  const connection = getConnection() as DbConnection | null;

  const event = events[0];
  const seated = joinState === 'joined';

  useEffect(() => {
    const timer = window.setTimeout(() => setGraceElapsed(true), 3000);
    return () => window.clearTimeout(timer);
  }, [eventId]);

  // The stack of bars follows the viewport: a narrow screen gets shorter, more
  // numerous bars. Re-reading on change keeps a rotated phone or a resized
  // window on the layout that suits it, and each layout keeps its own splits.
  useEffect(() => {
    const query = window.matchMedia(COMPACT_LAYOUT_QUERY);
    const onChange = (event: MediaQueryListEvent) => setCompactViewport(event.matches);
    setCompactViewport(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const query = window.matchMedia(DOCKED_LAYOUT_QUERY);
    const onChange = (event: MediaQueryListEvent) => setDocked(event.matches);
    setDocked(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  // History already in the chat when it first loads doesn't count as unread;
  // after that, anything that arrives while the pop-up is closed does.
  const chatVisible = !docked || chatOpen;
  useEffect(() => {
    if (othersMessages === null) return;
    setSeenMessages((seen) => (seen === null || chatVisible ? othersMessages : seen));
  }, [othersMessages, chatVisible]);
  const unreadMessages = seenMessages === null || othersMessages === null
    ? 0 : Math.max(0, othersMessages - seenMessages);

  // The pop-up takes focus when it opens and hands it back to the bubble when
  // Escape closes it, so keyboard users don't lose their place.
  useEffect(() => {
    if (!docked || !chatOpen) return;
    const panel = chatPanelRef.current;
    (panel?.querySelector<HTMLElement>('input:not(:disabled)') ?? panel)?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setChatOpen(false);
      chatBubbleRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [docked, chatOpen]);

  // Local splits are per device and per event: load them when the event changes.
  useEffect(() => {
    if (!eventId) return;
    setLocalCuts(loadLocalCuts(eventId));
    setLoadedEventId(eventId);
    setMyRangesByDay(emptyDays());
    setHistory({});
    lastSentRef.current = {};
    sawSelfRef.current = false;
    setJoinState('waiting');
  }, [eventId]);

  useEffect(() => {
    if (eventId && loadedEventId === eventId) saveLocalCuts(eventId, localCuts);
  }, [eventId, loadedEventId, localCuts]);

  /**
   * Take a seat as soon as the event is known to exist. The module refuses a
   * thirteenth person, and refuses writes from anyone without a seat, so this
   * one call decides whether the board is editable.
   */
  useEffect(() => {
    if (!eventId || !event || !isActive) return;
    const conn = getConnection() as DbConnection | null;
    if (!conn) return;

    let cancelled = false;
    setJoinState((previous) => (previous === 'joined' ? previous : 'joining'));

    conn.reducers.joinSession({ eventId }).then(
      () => {
        if (!cancelled) setJoinState('joined');
      },
      (error: unknown) => {
        if (cancelled) return;
        // A capacity refusal says nothing about the session, so the board waits
        // rather than claiming the session ended.
        if (isServiceUnavailable(error)) {
          setUnavailable(true);
          return;
        }
        // Anything other than a full room means the session went away between
        // rendering and joining, which the missing-event screen then explains.
        setJoinState(errorText(error).includes('session full') ? 'full' : 'ended');
      }
    );

    return () => {
      cancelled = true;
    };
  }, [eventId, event?.id, isActive, joinNonce]);

  // The organiser can delete a participant row from under us. Seeing our own row
  // appear and then vanish is the only reliable signal that it was deliberate.
  useEffect(() => {
    if (!myIdentity || !participantsReady) return;
    const present = participants.some((row) => row.identity.toHexString() === myIdentity);

    if (present) {
      sawSelfRef.current = true;
      return;
    }
    if (sawSelfRef.current && joinState === 'joined') {
      sawSelfRef.current = false;
      setJoinState('kicked');
    }
  }, [participants, participantsReady, myIdentity, joinState]);

  const boardRows: AvailabilityRow[] = useMemo(
    () =>
      rows.map((row) => ({
        identity: row.identity.toHexString(),
        dayIndex: row.dayIndex,
        startMinute: row.startMinute,
        durationMinutes: row.durationMinutes,
        offsetMinutes: row.offsetMinutes,
      })),
    [rows]
  );

  const participantList = useMemo(
    () => participants.map((row) => ({ identity: row.identity.toHexString(), name: row.name })),
    [participants]
  );
  const onlineIdentities = useMemo(
    () => new Set(seats.map((row) => row.identity.toHexString())),
    [seats]
  );
  const names = useMemo(() => nameMap(participantList), [participantList]);

  const myParticipant = myIdentity
    ? participantList.find((row) => row.identity === myIdentity)
    : undefined;
  const creatorIdentity = event ? event.creator.toHexString() : null;
  const viewerIsCreator = creatorIdentity !== null && creatorIdentity === myIdentity;

  const visibleDays = useMemo(() => {
    if (!event) return [];
    const covered = new Set(event.days);
    return DAY_INDEXES.filter((dayIndex) => covered.has(dayIndex));
  }, [event]);

  /** The viewer's own availability as the database currently reports it. */
  const serverRangesByDay = useMemo(() => {
    const perDay = emptyDays();
    if (!myIdentity) return perDay;

    for (const row of boardRows) {
      if (row.identity !== myIdentity) continue;
      for (const projected of projectRun(
        row.dayIndex,
        row.startMinute,
        row.durationMinutes,
        row.offsetMinutes,
        viewerOffset
      )) {
        perDay[projected.dayIndex].push({
          startMinute: projected.startMinute,
          endMinute: projected.endMinute,
        });
      }
    }
    return perDay.map(normalizeRanges);
  }, [boardRows, myIdentity, viewerOffset]);

  // Adopt what the database reports unless this device has a write still in
  // flight for that day, in which case the local view is already ahead of it.
  useEffect(() => {
    setMyRangesByDay((previous) => {
      let changed = false;
      const next = previous.slice();

      for (const dayIndex of DAY_INDEXES) {
        const server = serverRangesByDay[dayIndex];
        const serverKey = rangesKey(server);
        const sent = lastSentRef.current[dayIndex];

        if (sent && sent.key === serverKey) {
          delete lastSentRef.current[dayIndex];
        } else if (sent && Date.now() - sent.at < PENDING_WRITE_GUARD_MS) {
          continue;
        } else if (sent) {
          delete lastSentRef.current[dayIndex];
        }

        if (rangesKey(previous[dayIndex]) !== serverKey) {
          next[dayIndex] = server;
          changed = true;
        }
      }

      return changed ? next : previous;
    });
  }, [serverRangesByDay]);

  const board = useMemo(
    () => buildBoardModel(boardRows, viewerOffset, dayCuts, layout, myRangesByDay),
    [boardRows, viewerOffset, dayCuts, layout, myRangesByDay]
  );

  const missing = eventsReady && !event && graceElapsed;

  /**
   * Reports a failed write. Only a capacity refusal is worth interrupting the
   * board for; everything else — a lost seat, a stale session — is already
   * explained by the state the tables put the page in, and goes to the console.
   */
  const reportWriteFailure = (label: string, error: unknown) => {
    window.dispatchEvent(new CustomEvent("bug:activity", { detail: label }));
    console.error(label, error);
    if (isServiceUnavailable(error)) setUnavailable(true);
  };

  const writeDay = (dayIndex: number, ranges: readonly Range[]) => {
    if (!seated) return;

    const normalized = normalizeRanges(ranges);
    const segments = segmentsFromRanges(normalized);

    lastSentRef.current[dayIndex] = { key: rangesKey(normalized), at: Date.now() };
    setMyRangesByDay((previous) => {
      const next = previous.slice();
      next[dayIndex] = normalized;
      return next;
    });

    if (!eventId || !connection) return;
    connection.reducers
      .setDayAvailability({ eventId, dayIndex, offsetMinutes: viewerOffset, segments })
      .catch((error: unknown) => reportWriteFailure('Could not save availability', error));
  };

  const pushSnapshot = (dayIndex: number) => {
    const snapshot: DaySnapshot = {
      cuts: dayCuts[dayIndex] ?? [],
      ranges: myRangesByDay[dayIndex],
    };
    setHistory((previous) => {
      const stack = previous[dayIndex] ?? [];
      return { ...previous, [dayIndex]: [...stack, snapshot].slice(-HISTORY_LIMIT) };
    });
  };

  /** Replaces one day's cuts in the active layout, leaving other layouts alone. */
  const setDayCuts = (dayIndex: number, cuts: number[]) => {
    setLocalCuts((previous) => ({
      ...previous,
      [layout.barMinutes]: { ...(previous[layout.barMinutes] ?? {}), [dayIndex]: cuts },
    }));
  };

  const toggleSegment = (dayIndex: number, startMinute: number, endMinute: number) => {
    const ranges = myRangesByDay[dayIndex];
    pushSnapshot(dayIndex);
    writeDay(
      dayIndex,
      rangeCovered(ranges, startMinute, endMinute)
        ? subtractRange(ranges, startMinute, endMinute)
        : addRange(ranges, startMinute, endMinute)
    );
  };

  const splitSegment = (dayIndex: number, startMinute: number, endMinute: number) => {
    const points = subdivisionPoints(startMinute, endMinute, layout);
    if (points.length === 0) return;

    pushSnapshot(dayIndex);
    setDayCuts(dayIndex, normalizeCuts([...(dayCuts[dayIndex] ?? []), ...points]));
  };

  const undoDay = (dayIndex: number) => {
    const stack = history[dayIndex] ?? [];
    const snapshot = stack[stack.length - 1];
    if (!snapshot) return;

    setHistory((previous) => ({
      ...previous,
      [dayIndex]: (previous[dayIndex] ?? []).slice(0, -1),
    }));
    setDayCuts(dayIndex, snapshot.cuts);
    writeDay(dayIndex, snapshot.ranges);
  };

  const resetDay = (dayIndex: number) => {
    pushSnapshot(dayIndex);
    setDayCuts(dayIndex, []);
    writeDay(dayIndex, []);
  };

  const commitName = (name: string) => {
    if (!eventId || !connection || !seated) return;
    connection.reducers
      .setParticipantName({ eventId, name })
      .catch((error: unknown) => reportWriteFailure('Could not save your name', error));
  };

  const removeParticipant = (identityHex: string) => {
    const row = participants.find((entry) => entry.identity.toHexString() === identityHex);
    if (!eventId || !connection || !row) return;
    connection.reducers
      .kickParticipant({ eventId, identity: row.identity })
      .catch((error: unknown) => reportWriteFailure('Could not remove that person', error));
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch (error) {
      console.error('Could not copy the link', error);
    }
  };

  return (
    <div className='board-page min-h-screen text-foreground antialiased'>
      <SiteHeader eventTitle={event?.name ?? 'Event board'} />

      <main className='board-layout'>
        <div className='board-main'>
        {missing ? (
          <section className='rounded-xl border border-border/60 bg-card p-8 text-center shadow-sm'>
            <h1 className='text-lg font-semibold'>This session is over</h1>
            <p className='mt-2 text-sm text-muted-foreground'>
              A session is deleted five minutes after the last person leaves it. The link may also be
              mistyped, or the event was never created.
            </p>
            <Button asChild variant='outline' className='mt-5'>
              <Link to='/'>Create an event</Link>
            </Button>
          </section>
        ) : !event ? (
          <p className='py-16 text-center text-sm text-muted-foreground'>
            {isActive ? 'Loading event…' : 'Connecting to the scheduler…'}
          </p>
        ) : (
          <>
            <SessionBar
              participants={participantList}
              onlineIdentities={onlineIdentities}
              creatorIdentity={creatorIdentity}
              viewerIdentity={myIdentity}
              viewerIsCreator={viewerIsCreator}
              seated={seated}
              derivedName={myIdentity ? participantName(myIdentity) : ''}
              storedName={myParticipant?.name ?? ''}
              onNameCommit={commitName}
              onKick={removeParticipant}
            />

            {joinState === 'full' ? (
              <p className='rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-700 dark:text-amber-300'>
                This session is full — {MAX_CONCURRENT} people are already in it. You can watch the
                board, but only people with a seat can answer. Try again once somebody leaves.
              </p>
            ) : null}

            {joinState === 'kicked' ? (
              <p className='flex flex-wrap items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive'>
                The organiser removed you from this session, which cleared your picks.
                <Button variant='outline' size='xs' onClick={() => setJoinNonce((n) => n + 1)}>
                  Rejoin
                </Button>
              </p>
            ) : null}

            {joinState === 'ended' ? (
              <p className='rounded-lg border border-border/60 bg-muted/40 px-4 py-3 text-xs text-muted-foreground'>
                Could not take a seat in this session — it may have just ended.
              </p>
            ) : null}

            {unavailable ? (
              <p className='rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-700 dark:text-amber-300'>
                {SERVICE_UNAVAILABLE_MESSAGE}
              </p>
            ) : null}

            <section className='board-summary flex flex-col gap-3'>
              <div className='flex flex-wrap items-end justify-between gap-3'>
                <div>
                  <h1 className='text-2xl font-semibold tracking-tight'>{event.name}</h1>
                  <p className='mt-1 text-sm text-muted-foreground'>
                    Looking for a {formatDurationLabel(event.durationMinutes)} slot ·{' '}
                    {board.responderCount === 0
                      ? 'nobody has answered yet'
                      : `${board.responderCount} ${board.responderCount === 1 ? 'person has' : 'people have'} answered`}
                  </p>
                </div>
                <Button variant='outline' size='sm' onClick={copyLink}>
                  {copied ? 'Link copied' : 'Copy link'}
                </Button>
              </div>

              <div className='flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-border/50 bg-muted/30 px-4 py-3 text-xs text-muted-foreground'>
                <span>Click a block to mark yourself free</span>
                <span>Double-click or long-press to split it finer</span>
                <span>Hover a block to see who voted for it</span>
                <span className='flex items-center gap-1.5'>
                  <span
                    className='inline-block size-3 rounded-[3px] outline-2 outline-offset-[-2px] outline-foreground/90'
                    style={{ backgroundColor: availabilityColor(1) }}
                  />
                  your pick
                </span>
                {LEGEND_STOPS.map(({ ratio, label }) => (
                  <span key={ratio} className='flex items-center gap-1.5'>
                    <span
                      className='inline-block size-3 rounded-[3px]'
                      style={{ backgroundColor: availabilityColor(ratio) }}
                    />
                    {label}
                  </span>
                ))}
              </div>
            </section>

            <div className='flex flex-col gap-3'>
              {board.days
                .filter((day) => visibleDays.includes(day.dayIndex))
                .map((day) => (
                  <DayCard
                    key={day.dayIndex}
                    day={day}
                    responderCount={board.responderCount}
                    viewerIdentity={myIdentity}
                    names={names}
                    interactive={seated}
                    canUndo={seated && (history[day.dayIndex]?.length ?? 0) > 0}
                    canReset={
                      seated &&
                      (myRangesByDay[day.dayIndex].length > 0 ||
                        (dayCuts[day.dayIndex]?.length ?? 0) > 0)
                    }
                    onToggle={(startMinute, endMinute) =>
                      toggleSegment(day.dayIndex, startMinute, endMinute)
                    }
                    onSplit={(startMinute, endMinute) =>
                      splitSegment(day.dayIndex, startMinute, endMinute)
                    }
                    onUndo={() => undoDay(day.dayIndex)}
                    onReset={() => resetDay(day.dayIndex)}
                  />
                ))}
            </div>

            <p className='pb-6 text-center text-xs text-muted-foreground/70'>
              Times are shown in your local timezone ({viewerOffset >= 0 ? '+' : '−'}
              {formatOffset(viewerOffset)}).
              {myIdentity ? ` You are ${names.get(myIdentity) ?? participantName(myIdentity)}.` : ''}{' '}
              Splits are yours alone; colours count everyone who has answered.
            </p>
          </>
        )}
        </div>

        {event && !missing ? (
          // A side column on wide screens. When docked, CSS dissolves this
          // wrapper: voice falls in under the board and chat becomes a pop-up.
          <div className='board-side'>
            <div id={VOICE_PANEL_ID} className='board-voice' tabIndex={-1}>
              <MeetingVoiceChat
                key={`${event.id}:${connection?.connectionId?.toHexString() ?? ''}:${seated && isActive}`}
                eventId={event.id}
                connectionId={seated && isActive ? connection?.connectionId?.toHexString() : undefined}
                token={seated && isActive ? connection?.token : undefined}
                names={names}
                onSummaryChange={setVoice}
              />
            </div>
            <div
              id={CHAT_PANEL_ID}
              ref={chatPanelRef}
              className='board-chat'
              data-open={chatOpen || undefined}
              tabIndex={-1}
              role={docked ? 'dialog' : undefined}
              aria-label={docked ? 'Meeting chat' : undefined}
            >
              <MeetingTextChat
                key={event.id}
                eventId={event.id}
                identity={myIdentity}
                connection={connection}
                seated={seated && isActive}
                names={names}
                onOthersMessageCount={setOthersMessages}
                onClose={docked ? () => {
                  setChatOpen(false);
                  chatBubbleRef.current?.focus({ preventScroll: true });
                } : undefined}
              />
            </div>
            {!docked ? <div ref={setInkSlot} className='board-ink-slot' /> : null}
          </div>
        ) : null}
      </main>

      {event && !missing ? (
        <>
          <MeetingInk
            key={event.id}
            eventId={event.id}
            identity={myIdentity}
            connection={connection}
            canPaint={seated && isActive && !!connection}
            names={names}
            controlsHost={docked ? null : inkSlot}
          />
          {docked ? (
            <>
              <ChatBubble
                open={chatOpen}
                unread={unreadMessages}
                controls={CHAT_PANEL_ID}
                buttonRef={chatBubbleRef}
                onToggle={() => setChatOpen((open) => !open)}
              />
              <VoiceTab summary={voice} targetId={VOICE_PANEL_ID} />
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** `330` → `5:30`, `-300` → `5:00`. */
function formatOffset(offsetMinutes: number): string {
  const absolute = Math.abs(offsetMinutes);
  const hours = Math.floor(absolute / 60);
  const minutes = absolute % 60;
  return `${hours}:${String(minutes).padStart(2, '0')}`;
}
