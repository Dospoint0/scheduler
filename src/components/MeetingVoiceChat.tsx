import { useEffect, useRef, useState } from 'react';
import type { Room } from 'livekit-client';
import { Button } from '@/components/ui/button';
import { displayName } from '@/lib/session';

const WORKER_URL = import.meta.env.VITE_VOICE_WORKER_URL?.replace(/\/+$/, '');
const POLL_MS = 1_000;
/** How often a seated viewer who is not in voice checks whether a call started. */
const OUTSIDE_POLL_MS = 15_000;

/** A one-line view of the call for compact indicators such as the mobile voice tab. */
export interface VoiceSummary {
  kind: 'off' | 'no-seat' | 'no-call' | 'waiting' | 'live' | 'joining' | 'lobby' | 'connecting' | 'in-call' | 'ended';
  micOn: boolean;
  /** Epoch milliseconds when the running call's time runs out, or null while the clock is paused. */
  endsAt: number | null;
}

interface VoiceStatus {
  phase: 'idle' | 'lobby' | 'connecting' | 'active' | 'ended';
  joined: boolean;
  remainingMs: number;
  totalMs: number;
  endedReason?: 'budget' | 'room-limit';
  activeSinceMs: number | null;
  serverNowMs: number;
  generation: string | null;
  room?: { url: string; token: string };
}

interface VoiceProps {
  eventId: string;
  connectionId?: string;
  token?: string;
}

const labels: Record<Exclude<VoiceStatus['phase'], 'ended'>, string> = {
  idle: 'Voice is audio-only. Your microphone starts muted.',
  lobby: 'Waiting for another member. The timer is paused.',
  connecting: 'Connecting members to voice…',
  active: 'Voice call in progress.',
};

class VoiceRequestError extends Error {
  constructor(readonly status: number) {
    super('Voice request failed');
  }
}

async function requestVoice(
  props: VoiceProps,
  intentId: string,
  action: 'join' | 'status' | 'leave',
  signal?: AbortSignal
): Promise<VoiceStatus> {
  const response = await fetch(`${WORKER_URL}/voice/session`, {
    method: 'POST',
    signal,
    keepalive: action === 'leave',
    headers: { Authorization: `Bearer ${props.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventId: props.eventId, connectionId: props.connectionId, intentId, action }),
  });
  if (!response.ok) throw new VoiceRequestError(response.status);
  return response.json() as Promise<VoiceStatus>;
}

const formatRemaining = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1_000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

export function MeetingVoiceChat({ eventId, connectionId, token, names, onSummaryChange }: VoiceProps & {
  names: ReadonlyMap<string, string>;
  onSummaryChange?: (summary: VoiceSummary) => void;
}) {
  const [intentId, setIntentId] = useState<string | null>(null);
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  /** The call's real phase as seen from outside it, so a viewer can tell a call is running. */
  const [outsidePhase, setOutsidePhase] = useState<VoiceStatus['phase'] | null>(null);
  const [error, setError] = useState('');
  const [deadline, setDeadline] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const [connected, setConnected] = useState(false);
  const [canPublish, setCanPublish] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [micBusy, setMicBusy] = useState(false);
  const [playbackBlocked, setPlaybackBlocked] = useState(false);
  const [remoteIdentities, setRemoteIdentities] = useState<string[]>([]);
  const audioContainer = useRef<HTMLDivElement>(null);
  const roomRef = useRef<Room | null>(null);

  useEffect(() => {
    if (deadline === null) return;
    const timer = window.setInterval(() => setNow(performance.now()), 250);
    return () => window.clearInterval(timer);
  }, [deadline]);

  useEffect(() => {
    if (!WORKER_URL || intentId || !token || !connectionId) return;
    const abort = new AbortController();
    let timer: number | undefined;
    const schedule = () => { if (!abort.signal.aborted) timer = window.setTimeout(check, OUTSIDE_POLL_MS); };
    function check() {
      // A background tab doesn't need to know; it checks again once visible.
      if (document.visibilityState === 'hidden') return schedule();
      void requestVoice({ eventId, connectionId: connectionId!, token: token! }, crypto.randomUUID(), 'status', abort.signal)
        .then(next => {
          if (abort.signal.aborted) return;
          setOutsidePhase(next.phase);
          setStatus({ ...next, phase: next.phase === 'ended' ? 'ended' : 'idle' });
          // A spent budget never comes back, so there is nothing left to watch for.
          if (next.phase !== 'ended') schedule();
        }, schedule);
    }
    check();
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [eventId, connectionId, token, intentId]);

  useEffect(() => {
    if (!WORKER_URL || !intentId || !token || !connectionId) return;
    const props = { eventId, connectionId, token };
    const abort = new AbortController();
    let timeout: number | undefined;
    let mediaGeneration: string | null = null;
    let didJoin = false;
    let attempt = 0;
    let terminal = false;
    const audio = new Set<HTMLMediaElement>();

    function releaseMedia() {
      mediaGeneration = null;
      attempt += 1;
      const room = roomRef.current;
      roomRef.current = null;
      for (const element of audio) element.remove();
      audio.clear();
      if (room) {
        room.removeAllListeners();
        void room.disconnect().catch(() => {});
      }
      if (!abort.signal.aborted) {
        setConnected(false);
        setCanPublish(false);
        setMicOn(false);
        setPlaybackBlocked(false);
        setRemoteIdentities([]);
      }
    }

    async function connectMedia(generation: string, credentials: NonNullable<VoiceStatus['room']>) {
      releaseMedia();
      mediaGeneration = generation;
      const mediaAttempt = attempt;
      const isCurrent = () => !abort.signal.aborted && attempt === mediaAttempt;
      try {
        const { Room, RoomEvent, Track } = await import('livekit-client');
        if (!isCurrent()) return;
        const room = new Room();
        roomRef.current = room;
        room.on(RoomEvent.TrackSubscribed, (track) => {
          if (!isCurrent() || track.kind !== Track.Kind.Audio) return;
          const element = track.attach();
          audio.add(element);
          audioContainer.current?.appendChild(element);
        });
        room.on(RoomEvent.TrackUnsubscribed, (track) => {
          for (const element of track.detach()) {
            audio.delete(element);
            element.remove();
          }
        });
        const updatePermissions = () => {
          if (isCurrent()) setCanPublish(room.localParticipant.permissions?.canPublish === true);
        };
        const updateRoster = () => {
          if (isCurrent()) setRemoteIdentities([...room.remoteParticipants.keys()]);
        };
        room.on(RoomEvent.ParticipantConnected, updateRoster);
        room.on(RoomEvent.ParticipantDisconnected, updateRoster);
        room.on(RoomEvent.ParticipantPermissionsChanged, updatePermissions);
        room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
          if (isCurrent()) setPlaybackBlocked(!room.canPlaybackAudio);
        });
        room.on(RoomEvent.Reconnecting, () => { if (isCurrent()) setConnected(false); });
        room.on(RoomEvent.Reconnected, () => {
          if (!isCurrent()) return;
          setConnected(true);
          updateRoster();
          updatePermissions();
        });
        room.on(RoomEvent.Disconnected, () => { if (isCurrent()) releaseMedia(); });
        await room.connect(credentials.url, credentials.token);
        if (!isCurrent()) return;
        updatePermissions();
        updateRoster();
        setConnected(true);
        setPlaybackBlocked(!room.canPlaybackAudio);
        setError('');
      } catch {
        if (!isCurrent()) return;
        releaseMedia();
        setError('Could not connect to the voice room. Retrying…');
      }
    }

    async function sync() {
      try {
        const next = await requestVoice(props, intentId!, didJoin ? 'status' : 'join',
          AbortSignal.any([abort.signal, AbortSignal.timeout(6_000)]));
        if (abort.signal.aborted) return;
        didJoin = true;
        const receivedAt = performance.now();
        setStatus(next);
        setNow(receivedAt);
        setDeadline(next.phase === 'active' ? receivedAt + next.remainingMs : null);
        if (!next.joined || next.phase === 'ended') {
          terminal = true;
          releaseMedia();
          setIntentId(null);
          return;
        }
        if (!next.generation || (next.phase !== 'connecting' && next.phase !== 'active')) {
          releaseMedia();
        } else if (next.room && mediaGeneration !== next.generation) {
          void connectMedia(next.generation, next.room);
        }
      } catch (cause) {
        if (abort.signal.aborted) return;
        setDeadline(null);
        releaseMedia();
        const code = cause instanceof VoiceRequestError ? cause.status : 0;
        if (code === 401 || code === 403 || code === 409 || code === 404) {
          setError(code === 409 ? 'Voice is full, or you’re already in it in another tab.' : 'An active meeting seat is required.');
          setStatus(null);
          setIntentId(null);
          return;
        }
        setError('Voice is temporarily unavailable. Retrying…');
      }
      timeout = window.setTimeout(() => { void sync(); }, POLL_MS);
    }

    const pageLeave = () => { void requestVoice(props, intentId, 'leave').catch(() => {}); };
    window.addEventListener('pagehide', pageLeave);
    // Schedule the request after mounting so Strict Mode's effect probe cannot join twice.
    timeout = window.setTimeout(() => { void sync(); }, 0);
    return () => {
      window.removeEventListener('pagehide', pageLeave);
      window.clearTimeout(timeout);
      abort.abort();
      releaseMedia();
      if (didJoin && !terminal) pageLeave();
    };
  }, [eventId, connectionId, token, intentId]);

  const phase = status?.phase ?? 'idle';
  const remaining = deadline === null ? status?.remainingMs : deadline - now;
  const extended = status?.totalMs === 900_000;
  const seatless = !token || !connectionId;
  const callRunning = outsidePhase === 'active' || outsidePhase === 'connecting';
  const phaseLabel = phase === 'ended'
    ? (status?.endedReason === 'room-limit'
      ? 'This meeting has reached its voice reconnection limit.'
      : `This meeting has used its ${extended ? 'fifteen' : 'five'} minutes of voice chat.`)
    : !intentId && callRunning ? 'A call is in progress. Join to listen and talk.'
    : !intentId && outsidePhase === 'lobby' ? 'Someone is waiting in voice. Join to start the call.'
    : labels[phase];

  const summaryKind: VoiceSummary['kind'] = !WORKER_URL ? 'off'
    : intentId ? (!status ? 'joining'
      : phase === 'ended' ? 'ended'
      : phase === 'active' ? (connected ? 'in-call' : 'connecting')
      : phase === 'connecting' ? 'connecting' : 'lobby')
    : seatless ? 'no-seat'
    : phase === 'ended' ? 'ended'
    : callRunning ? 'live'
    : outsidePhase === 'lobby' ? 'waiting' : 'no-call';
  // `deadline` is on the performance clock; anchoring it to epoch time keeps it
  // stable across polls, so the parent only re-renders when something changes.
  const endsAt = summaryKind === 'in-call' && deadline !== null
    ? Math.round((performance.timeOrigin + deadline) / 1_000) * 1_000 : null;
  const summaryListener = useRef(onSummaryChange);
  summaryListener.current = onSummaryChange;
  useEffect(() => {
    summaryListener.current?.({ kind: summaryKind, micOn, endsAt });
  }, [summaryKind, micOn, endsAt]);
  const leave = () => {
    setIntentId(null);
    setStatus(null);
    setDeadline(null);
    setError('');
    setConnected(false);
    setCanPublish(false);
    setMicOn(false);
    setPlaybackBlocked(false);
    setRemoteIdentities([]);
  };

  return (
    <section aria-label='Voice chat' className='flex flex-col gap-3 rounded-xl border border-border bg-card p-4 text-card-foreground'>
      <div className='flex items-center justify-between gap-2'>
        <h2 className='font-semibold'>Voice chat</h2>
        {WORKER_URL && remaining !== undefined && <span className='font-mono text-sm tabular-nums' aria-label='Voice time remaining'>{formatRemaining(remaining)}</span>}
      </div>
      <p className='text-sm text-muted-foreground' role='status'>
        {!WORKER_URL ? 'Voice chat is not configured for this site.' : intentId && !status ? 'Joining voice…' : phaseLabel}
      </p>
      {error && <p role='alert' className='text-sm text-destructive'>{error}</p>}
      <div className='flex flex-wrap gap-2'>
        {intentId ? <Button size='sm' variant='outline' onClick={leave}>Leave voice</Button> : (
          <Button size='sm' disabled={!WORKER_URL || seatless || phase === 'ended'} onClick={() => {
            setError('');
            setStatus(null);
            setIntentId(crypto.randomUUID());
          }}>Join voice</Button>
        )}
        {intentId && phase === 'active' && (
          <Button size='sm' variant='outline' disabled={!connected || !canPublish || micBusy} onClick={async () => {
            const room = roomRef.current;
            if (!room) return;
            setMicBusy(true);
            try {
              await room.localParticipant.setMicrophoneEnabled(!micOn);
              if (roomRef.current === room) setMicOn(room.localParticipant.isMicrophoneEnabled);
            } catch {
              if (roomRef.current === room) setError('Could not change the microphone. Check browser permissions and try again.');
            } finally {
              setMicBusy(false);
            }
          }}>{micOn ? 'Mute microphone' : 'Unmute microphone'}</Button>
        )}
        {intentId && playbackBlocked && <Button size='sm' variant='outline' onClick={() => {
          void roomRef.current?.startAudio().catch(() => setError('Could not start audio playback.'));
        }}>Enable audio playback</Button>}
      </div>
      {intentId && connected && phase === 'active' && (
        <ul aria-label='People in voice' className='flex flex-wrap gap-2 text-xs text-muted-foreground'>
          <li>You</li>
          {remoteIdentities.map(id => <li key={id}>{displayName(id, names.get(id))}</li>)}
        </ul>
      )}
      <div ref={audioContainer} />
    </section>
  );
}
