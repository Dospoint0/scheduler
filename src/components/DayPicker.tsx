import { Button } from '@/components/ui/button';
import { DAY_NAMES } from '@/lib/slots';

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAYS = [0, 1, 2, 3, 4];
const WEEKEND = [5, 6];

const PRESETS: ReadonlyArray<{ label: string; days: readonly number[] }> = [
  { label: 'Whole week', days: ALL_DAYS },
  { label: 'Weekdays', days: WEEKDAYS },
  { label: 'Weekend', days: WEEKEND },
];

interface DayPickerProps {
  /** Weekday indexes the event covers, 0 = Monday. */
  selected: readonly number[];
  onChange: (days: number[]) => void;
}

/**
 * Which days the event is about.
 *
 * Only these days appear on the board, and the module refuses a vote for any
 * other day, so the choice is a real limit rather than a display filter. The
 * last day cannot be switched off: an event with no days has nothing to ask.
 */
export function DayPicker({ selected, onChange }: DayPickerProps) {
  const chosen = new Set(selected);

  const toggle = (dayIndex: number) => {
    const next = new Set(chosen);
    if (next.has(dayIndex)) {
      if (next.size === 1) return;
      next.delete(dayIndex);
    } else {
      next.add(dayIndex);
    }
    onChange(ALL_DAYS.filter((day) => next.has(day)));
  };

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <span className='text-[.95rem] font-semibold text-foreground'>Days</span>
        <div className='flex flex-wrap gap-2'>
          {PRESETS.map((preset) => (
            <Button
              key={preset.label}
              type='button'
              variant='outline'
              size='sm'
              className='min-h-10 px-3 text-sm'
              aria-pressed={chosen.size === preset.days.length && preset.days.every(day => chosen.has(day))}
              onClick={() => onChange([...preset.days])}
            >
              {preset.label}
            </Button>
          ))}
        </div>
      </div>

      <div className='grid grid-cols-2 gap-x-4 gap-y-1 xl:grid-cols-4'>
        {DAY_NAMES.map((name, dayIndex) => {
          const checked = chosen.has(dayIndex);
          const lastOne = checked && chosen.size === 1;
          return (
            <label
              key={name}
              title={lastOne ? 'An event needs at least one day' : undefined}
              className='flex min-h-10 cursor-pointer items-center gap-2 text-sm text-foreground'
            >
              <input
                type='checkbox'
                checked={checked}
                disabled={lastOne}
                onChange={() => toggle(dayIndex)}
                className='size-4 accent-primary disabled:cursor-not-allowed'
              />
              {name}
            </label>
          );
        })}
      </div>
    </div>
  );
}
