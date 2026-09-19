import { Button } from '@/components/ui/button';
import type { DayModel } from '@/lib/board';
import { DAY_NAMES, formatClock } from '@/lib/slots';

import { TimeBar } from './TimeBar';

interface DayCardProps {
  day: DayModel;
  responderCount: number;
  /** Hex identity of the viewer, so their own name can be marked in name lists. */
  viewerIdentity: string | null;
  /** Identity → display name, for the hover list. */
  names: ReadonlyMap<string, string>;
  /** False when the viewer holds no seat in the session. */
  interactive: boolean;
  canUndo: boolean;
  canReset: boolean;
  onToggle: (startMinute: number, endMinute: number) => void;
  onSplit: (startMinute: number, endMinute: number) => void;
  onUndo: () => void;
  onReset: () => void;
}

/** One weekday: its name, its stacked bars, and its own undo controls. */
export function DayCard({
  day,
  responderCount,
  viewerIdentity,
  names,
  interactive,
  canUndo,
  canReset,
  onToggle,
  onSplit,
  onUndo,
  onReset,
}: DayCardProps) {
  return (
    <section className='rounded-xl border border-border/60 bg-card p-4 shadow-sm'>
      <header className='mb-3 flex items-center justify-between gap-3'>
        <h2 className='text-sm font-semibold tracking-tight'>{DAY_NAMES[day.dayIndex]}</h2>
        <div className='flex items-center gap-1'>
          <Button
            variant='ghost'
            size='xs'
            onClick={onUndo}
            disabled={!canUndo}
            aria-label={`Undo my last change on ${DAY_NAMES[day.dayIndex]}`}
          >
            Undo
          </Button>
          <Button
            variant='ghost'
            size='xs'
            onClick={onReset}
            disabled={!canReset}
            aria-label={`Clear my availability on ${DAY_NAMES[day.dayIndex]}`}
          >
            Reset
          </Button>
        </div>
      </header>

      <div className='flex flex-col gap-1.5'>
        {day.bars.map((bar) => (
          <div key={bar.barIndex} className='flex items-center gap-3'>
            <span className='w-[86px] shrink-0 text-right text-[11px] tabular-nums text-muted-foreground'>
              {formatClock(bar.startMinute)}–{formatClock(bar.endMinute)}
            </span>
            <TimeBar
              bar={bar}
              responderCount={responderCount}
              viewerIdentity={viewerIdentity}
              names={names}
              interactive={interactive}
              onToggle={onToggle}
              onSplit={onSplit}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
