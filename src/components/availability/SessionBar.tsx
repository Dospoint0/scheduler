import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  MAX_CONCURRENT,
  type ParticipantLike,
  buildRoster,
  disambiguate,
} from '@/lib/session';

/** Long enough that a name is not published a letter at a time, short enough to feel live. */
const NAME_COMMIT_DELAY_MS = 600;
const NAME_MAX_LENGTH = 24;

interface SessionBarProps {
  participants: readonly ParticipantLike[];
  /** Identities holding a seat right now. */
  onlineIdentities: ReadonlySet<string>;
  creatorIdentity: string | null;
  viewerIdentity: string | null;
  viewerIsCreator: boolean;
  /** False while the viewer holds no seat, which is also when names cannot be set. */
  seated: boolean;
  /** Derived from the viewer's identity, shown until they type something. */
  derivedName: string;
  /** What the database holds; `''` when the viewer never typed a name. */
  storedName: string;
  onNameCommit: (name: string) => void;
  onKick: (identity: string) => void;
}

/**
 * The strip above the board: your own name on the left, the session roster on
 * the right.
 *
 * The name box is the only place a name is chosen. It writes through a debounce
 * and on blur, so other people see the change without a request per keystroke,
 * and the roster is the same list for everyone — the organiser simply gets a
 * Remove button next to each name.
 */
export function SessionBar({
  participants,
  onlineIdentities,
  creatorIdentity,
  viewerIdentity,
  viewerIsCreator,
  seated,
  derivedName,
  storedName,
  onNameCommit,
  onKick,
}: SessionBarProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const timerRef = useRef<number | null>(null);
  const pendingRef = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const commitRef = useRef(onNameCommit);

  commitRef.current = onNameCommit;

  // A typed name wins over the stored one, so another device cannot rewrite the
  // box while it is being edited.
  const value = draft ?? (storedName.trim() || derivedName);

  const flush = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (pending !== null) commitRef.current(pending);
  };

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const roster = disambiguate(
    buildRoster(participants, onlineIdentities, creatorIdentity, viewerIdentity)
  );
  const seatedCount = onlineIdentities.size;

  return (
    <div ref={containerRef} className='relative flex flex-wrap items-center gap-2'>
      <label htmlFor='your-name' className='shrink-0 text-xs font-medium text-muted-foreground'>
        Your name
      </label>
      <Input
        id='your-name'
        value={value}
        maxLength={NAME_MAX_LENGTH}
        disabled={!seated}
        placeholder={derivedName || 'Waiting for a seat…'}
        title={
          seated
            ? 'Everyone in the session sees this name'
            : 'You need a seat in the session before you can set a name'
        }
        className='h-9 max-w-[220px] flex-1 text-sm'
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          pendingRef.current = next;
          if (timerRef.current !== null) window.clearTimeout(timerRef.current);
          timerRef.current = window.setTimeout(flush, NAME_COMMIT_DELAY_MS);
        }}
        onBlur={flush}
        onKeyDown={(event) => {
          if (event.key === 'Enter') flush();
        }}
      />

      <div className='ml-auto'>
        <Button
          variant='outline'
          size='sm'
          onClick={() => setOpen((previous) => !previous)}
          aria-expanded={open}
          aria-haspopup='true'
        >
          Session · {seatedCount}/{MAX_CONCURRENT}
        </Button>

        {open ? (
          <div className='absolute right-0 z-40 mt-1 w-72 rounded-lg border border-border bg-popover p-2 text-popover-foreground shadow-md'>
            <p className='px-2 pb-2 pt-1 text-[11px] text-muted-foreground'>
              {viewerIsCreator
                ? 'You created this session. Removing someone clears their picks.'
                : 'Everyone in this session. Only the organiser can remove people.'}
            </p>
            <ul className='flex flex-col'>
              {roster.map((entry) => (
                <li
                  key={entry.identity}
                  className='flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/60'
                >
                  <span
                    aria-hidden='true'
                    title={entry.online ? 'Connected now' : 'Not connected'}
                    className={`size-2 shrink-0 rounded-full ${
                      entry.online ? 'bg-emerald-500' : 'bg-muted-foreground/40'
                    }`}
                  />
                  <span className='min-w-0 flex-1 truncate'>{entry.name}</span>
                  {entry.isCreator ? (
                    <span className='shrink-0 text-[10px] uppercase tracking-wide text-muted-foreground'>
                      organiser
                    </span>
                  ) : null}
                  {viewerIsCreator && !entry.isCreator ? (
                    <Button
                      variant='ghost'
                      size='xs'
                      className='shrink-0 text-destructive hover:text-destructive'
                      onClick={() => onKick(entry.identity)}
                      aria-label={`Remove ${entry.name} from this session`}
                    >
                      Remove
                    </Button>
                  ) : null}
                </li>
              ))}
              {roster.length === 0 ? (
                <li className='px-2 py-1.5 text-sm text-muted-foreground'>Nobody here yet.</li>
              ) : null}
            </ul>
          </div>
        ) : null}
      </div>
    </div>
  );
}
