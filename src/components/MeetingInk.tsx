import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTable } from 'spacetimedb/react';

import { runInkCanvas, inkColor } from '@/lib/inkCanvas';
import { inkCoverage } from '@/lib/inkCoverage';
import { participantName } from '@/lib/participants';
import { tables, type DbConnection } from '@/module_bindings';

interface MeetingInkProps {
  eventId: string;
  identity: string | null;
  connection: DbConnection | null;
  canPaint: boolean;
  names: ReadonlyMap<string, string>;
  /** Where the mode picker and leaderboard go; floating in the corner when absent. */
  controlsHost?: HTMLElement | null;
}

const INK_MODE_KEY = 'scheduler-ink-mode';
type InkMode = 'paint' | 'watch' | 'hidden';

function readInkMode(): InkMode {
  const value = localStorage.getItem(INK_MODE_KEY);
  return value === 'watch' || value === 'hidden' ? value : 'paint';
}

export function MeetingInk(props: MeetingInkProps) {
  const { eventId } = props;
  const query = useMemo(() => tables.inkDisabledEvent.where(row => row.eventId.eq(eventId)), [eventId]);
  const [disabled, ready] = useTable(query);
  return ready && !disabled.length ? <InkGame {...props} /> : null;
}

function InkGame({ eventId, identity, connection, canPaint, names, controlsHost }: MeetingInkProps) {
  const query = useMemo(() => tables.inkBatch.where(row => row.eventId.eq(eventId)), [eventId]);
  const [rows, ready] = useTable(query);
  const [mode, setMode] = useState(readInkMode);
  const [failed, setFailed] = useState(false);
  const visible = mode !== 'hidden';
  const enabled = canPaint && ready && mode === 'paint';
  const coverage = useMemo(() => visible && ready ? inkCoverage(rows) : new Map<string, number>(), [rows, visible, ready]);
  const ranks = useMemo(() => {
    if (!visible || !ready) return [];
    const identities = new Set([...names.keys(), ...coverage.keys()]);
    return [...identities].map(identity => ({
      identity,
      name: names.get(identity) ?? participantName(identity),
      percent: coverage.get(identity) ?? 0,
    })).sort((a, b) => b.percent - a.percent || a.name.localeCompare(b.name) || a.identity.localeCompare(b.identity));
  }, [coverage, names, ready, visible]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const control = useRef<HTMLSelectElement>(null);
  const engine = useRef<ReturnType<typeof runInkCanvas>>(null);

  useEffect(() => {
    if (!canvas.current) return;
    let disposed = false;
    const renderer = runInkCanvas(canvas.current, identity, async points => {
      if (!connection) return;
      try {
        await connection.reducers.paintInk({ eventId, points });
        if (!disposed) setFailed(false);
      } catch (error) {
        if (!disposed) setFailed(true);
        throw error;
      }
    });
    engine.current = renderer;
    return () => {
      disposed = true;
      renderer?.dispose();
      engine.current = null;
    };
  }, [connection, eventId, identity]);

  useEffect(() => {
    engine.current?.setRows(rows, visible && ready);
  }, [rows, ready, visible, connection, eventId, identity]);

  useEffect(() => {
    engine.current?.setEnabled(enabled);
  }, [enabled, connection, eventId, identity]);

  useEffect(() => {
    localStorage.setItem(INK_MODE_KEY, mode);
  }, [mode]);

  const controls = (
    <div className="meeting-ink-controls">
      {ranks.length > 0 && (
        <section className="ink-leaderboard" aria-labelledby="ink-leaderboard-title">
          <h2 id="ink-leaderboard-title">Ink coverage</h2>
          <ol aria-label="Ranked by estimated share of the screen">
            {ranks.map(({ identity, name, percent }) => (
              <li key={identity}>
                <span className="ink-swatch" style={{ background: inkColor(identity) }} aria-hidden="true" />
                <span className="ink-player" title={name}>{name}</span>
                <span className="ink-score">{percent > 0 && percent < 0.1 ? '<0.1' : percent.toFixed(1)}%</span>
              </li>
            ))}
          </ol>
        </section>
      )}
      {enabled && failed && <p role="status">Ink couldn’t sync.</p>}
      <label>
        <span className="ink-swatch" aria-hidden="true"
          style={enabled && identity ? { background: inkColor(identity) } : undefined} />
        <span>Ink</span>
        <select ref={control} aria-label="Meeting ink mode" value={mode}
          onChange={event => setMode(event.target.value as InkMode)}>
          <option value="paint">Paint</option>
          <option value="watch">Watch only</option>
          <option value="hidden">Hide all ink</option>
        </select>
      </label>
    </div>
  );

  return (
    <>
      <canvas
        ref={canvas}
        className="meeting-ink-canvas"
        hidden={!visible}
        tabIndex={enabled ? 0 : -1}
        aria-hidden={!enabled}
        aria-label="Shared ink canvas"
        aria-describedby="ink-instructions"
        onKeyDown={event => {
          if (event.key !== 'Escape') return;
          setMode('watch');
          control.current?.focus({ preventScroll: true });
        }}
      />
      <p id="ink-instructions" className="sr-only">
        Move your pointer to paint. Use the arrow keys and Space to paint with the keyboard. Press Escape to stop painting.
      </p>
      {controlsHost ? createPortal(controls, controlsHost) : controls}
    </>
  );
}
