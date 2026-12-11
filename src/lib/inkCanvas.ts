import type { Identity } from 'spacetimedb';

type Point = { x: number; y: number };
type Batch = { sequence: bigint; identity: Identity; points: number[] };
type WetBatch = { points: number[]; started: number };

const COORDINATE_MAX = 1000;
const SEND_INTERVAL_MS = 150;
const SPREAD_MS = 190;

export function inkColor(identity: string) {
  let hash = 0;
  for (const digit of identity) hash = (Math.imul(hash, 31) + digit.charCodeAt(0)) >>> 0;
  return `hsl(${(hash % 36000) / 100} ${61 + (hash >>> 16) % 15}% ${41 + (hash >>> 24) % 12}%)`;
}

export function runInkCanvas(
  canvas: HTMLCanvasElement,
  identity: string | null,
  send: (points: number[]) => Promise<void>,
) {
  const canvasContext = canvas.getContext('2d');
  const dryCanvas = document.createElement('canvas');
  const dryContext = dryCanvas.getContext('2d');
  if (!canvasContext || !dryContext) return null;
  const context = canvasContext;
  const dry = dryContext;

  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const localColor = inkColor(identity ?? '');
  const arriving = new Map<bigint, number>();
  const pending = new Set<WetBatch>();
  let rows: Batch[] = [];
  let dryCount = 0;
  let subscribed = false;
  let enabled = false;
  let disposed = false;
  let frame = 0;
  let width = 0;
  let height = 0;
  let previousTime = 0;
  let lastSend = -Infinity;
  let touchPointer: number | null = null;
  let hovering = false;
  let target: Point = { x: 0, y: 0 };
  let brush: Point = target;
  let velocity: Point = { x: 0, y: 0 };
  let lastMark: Point = target;
  let wet: WetBatch = { points: [], started: 0 };
  let moving = false;
  let keyboard = false;

  function drawInk(ctx: CanvasRenderingContext2D, points: readonly number[], color: string, growth: number) {
    ctx.fillStyle = color;
    const radius = Math.min(25, Math.max(13, Math.min(width, height) * 0.027)) * growth;
    for (let i = 0; i < points.length; i += 2) {
      const x = points[i] * width / COORDINATE_MAX;
      const y = points[i + 1] * height / COORDINATE_MAX;
      const seed = (points[i] * 137 + points[i + 1] * 223) % 997;
      const angle = seed * 2.4;
      const size = radius * (0.78 + (seed % 19) / 50);
      ctx.beginPath();
      ctx.ellipse(x, y, size, size * 0.79, angle, 0, Math.PI * 2);
      if (seed % 3 === 0) {
        for (let drop = 0; drop < 4; drop++) {
          const direction = angle + drop * 1.35;
          const distance = size * (1.2 + ((seed + drop * 7) % 11) / 10);
          const dx = x + Math.cos(direction) * distance;
          const dy = y + Math.sin(direction) * distance;
          const r = size * (0.09 + ((seed + drop) % 5) * 0.035);
          ctx.moveTo(dx + r, dy);
          ctx.arc(dx, dy, r, 0, Math.PI * 2);
        }
      }
      ctx.fill();
    }
  }

  function requestDraw() {
    if (!disposed && !frame) frame = requestAnimationFrame(draw);
  }

  function mark(point: Point, time: number) {
    if (wet.points.length >= 48) return;
    if (!wet.points.length) wet.started = time;
    wet.points.push(
      Math.round(Math.min(1, Math.max(0, point.x / width)) * COORDINATE_MAX),
      Math.round(Math.min(1, Math.max(0, point.y / height)) * COORDINATE_MAX),
    );
    lastMark = point;
  }

  function draw(time: number) {
    frame = 0;
    if (!width || !height) return;
    const elapsed = Math.min(0.032, (time - previousTime) / 1000 || 0.016);
    previousTime = time;

    if (moving) {
      const dx = target.x - brush.x;
      const dy = target.y - brush.y;
      const friction = Math.exp(-21 * elapsed);
      velocity = {
        x: (velocity.x + dx * 240 * elapsed) * friction,
        y: (velocity.y + dy * 240 * elapsed) * friction,
      };
      brush = motion.matches ? target : {
        x: brush.x + velocity.x * elapsed,
        y: brush.y + velocity.y * elapsed,
      };
      const distance = Math.hypot(brush.x - lastMark.x, brush.y - lastMark.y);
      const samples = Math.floor(distance / 10);
      const from = lastMark;
      for (let step = 1; step <= samples && wet.points.length < 48; step++) {
        const ratio = step * 10 / distance;
        mark({ x: from.x + (brush.x - from.x) * ratio, y: from.y + (brush.y - from.y) * ratio }, time);
      }
      const needsSamples = Math.hypot(brush.x - lastMark.x, brush.y - lastMark.y) >= 10;
      moving = needsSamples || (!motion.matches && (Math.hypot(dx, dy) > 1 || Math.hypot(velocity.x, velocity.y) > 10));
    }

    if (wet.points.length && time - lastSend >= SEND_INTERVAL_MS && pending.size < 3) {
      lastSend = time;
      const batch = wet;
      wet = { points: [], started: 0 };
      pending.add(batch);
      void send(batch.points).catch(() => {}).finally(() => {
        pending.delete(batch);
        requestDraw();
      });
    }

    while (dryCount < rows.length) {
      const row = rows[dryCount];
      const started = arriving.get(row.sequence);
      if (!motion.matches && started !== undefined && time - started < SPREAD_MS) break;
      drawInk(dry, row.points, inkColor(row.identity.toHexString()), 1);
      arriving.delete(row.sequence);
      dryCount++;
    }

    context.clearRect(0, 0, width, height);
    context.drawImage(dryCanvas, 0, 0, width, height);
    for (const row of rows.slice(dryCount)) {
      const progress = Math.min(1, Math.max(0, (time - (arriving.get(row.sequence) ?? 0)) / SPREAD_MS));
      drawInk(context, row.points, inkColor(row.identity.toHexString()), 1 - 0.65 * (1 - progress) ** 2);
    }
    for (const batch of [...pending, wet]) {
      const growth = motion.matches ? 1 : Math.min(1, 0.6 + (time - batch.started) / SPREAD_MS);
      drawInk(context, batch.points, localColor, growth);
    }
    if (enabled && (moving || hovering || touchPointer !== null || keyboard)) {
      context.beginPath();
      context.arc(brush.x, brush.y, 8, 0, Math.PI * 2);
      context.strokeStyle = localColor;
      context.lineWidth = 2;
      context.stroke();
    }
    if (moving || (wet.points.length && pending.size < 3) || dryCount < rows.length ||
      [...pending].some(batch => time - batch.started < SPREAD_MS)) requestDraw();
  }

  function resize() {
    const bounds = canvas.getBoundingClientRect();
    const scale = Math.min(2, window.devicePixelRatio || 1);
    width = bounds.width;
    height = bounds.height;
    canvas.width = dryCanvas.width = Math.round(width * scale);
    canvas.height = dryCanvas.height = Math.round(height * scale);
    context.scale(scale, scale);
    dry.scale(scale, scale);
    if (keyboard) brush = { x: width / 2, y: height / 2 };
    else resetPointer();
    dryCount = 0;
    requestDraw();
  }

  function position(event: PointerEvent): Point {
    const bounds = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(width, event.clientX - bounds.left)),
      y: Math.max(0, Math.min(height, event.clientY - bounds.top)),
    };
  }

  function resetPointer() {
    hovering = false;
    touchPointer = null;
    moving = false;
    requestDraw();
  }

  function beginStroke(event: PointerEvent) {
    keyboard = false;
    moving = false;
    brush = target = position(event);
    velocity = { x: 0, y: 0 };
    mark(brush, performance.now());
    requestDraw();
  }

  function overControls(event: PointerEvent) {
    return event.target instanceof Element &&
      !!event.target.closest('.site-header, .meeting-ink-controls, .board-chat[data-open], .chat-bubble, .voice-tab');
  }

  function start(event: PointerEvent) {
    if (!enabled || event.pointerType === 'mouse' || !event.isPrimary ||
      touchPointer !== null || overControls(event) ||
      (event.target instanceof Element && event.target.closest('button, a, input, select, label, [role="button"]'))) return;
    touchPointer = event.pointerId;
    hovering = false;
    beginStroke(event);
  }

  function move(event: PointerEvent) {
    if (!enabled || !event.isPrimary) return;
    if (event.pointerType === 'touch' && event.pointerId !== touchPointer) return;
    if (overControls(event)) {
      if (hovering || touchPointer !== null) resetPointer();
      return;
    }
    if (event.pointerType !== 'touch' && !hovering && touchPointer === null) {
      hovering = true;
      beginStroke(event);
      return;
    }
    target = position(event);
    moving = true;
    requestDraw();
  }

  function stop(event: PointerEvent) {
    if (event.pointerId !== touchPointer) return;
    if (event.type === 'pointerup') {
      move(event);
      touchPointer = null;
      requestDraw();
    } else {
      resetPointer();
    }
  }

  function leave(event: PointerEvent) {
    if (event.relatedTarget === null && hovering) resetPointer();
  }

  function focus() {
    resetPointer();
    keyboard = true;
    brush = { x: width / 2, y: height / 2 };
    requestDraw();
  }

  function blur() {
    keyboard = false;
    requestDraw();
  }

  function key(event: KeyboardEvent) {
    if (!enabled || touchPointer !== null) return;
    const arrows: Record<string, Point> = {
      ArrowUp: { x: 0, y: -1 },
      ArrowDown: { x: 0, y: 1 },
      ArrowLeft: { x: -1, y: 0 },
      ArrowRight: { x: 1, y: 0 },
    };
    const direction = arrows[event.key];
    if (direction) {
      moving = false;
      hovering = false;
      keyboard = true;
      brush = {
        x: Math.max(0, Math.min(width, brush.x + direction.x * 22)),
        y: Math.max(0, Math.min(height, brush.y + direction.y * 22)),
      };
    } else if (event.code === 'Space') {
      mark(brush, performance.now());
    } else {
      return;
    }
    event.preventDefault();
    requestDraw();
  }

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const pointerOptions = { ...options, passive: true };
  window.addEventListener('pointerdown', start, pointerOptions);
  window.addEventListener('pointermove', move, pointerOptions);
  window.addEventListener('pointerup', stop, pointerOptions);
  window.addEventListener('pointercancel', stop, pointerOptions);
  window.addEventListener('pointerout', leave, pointerOptions);
  window.addEventListener('blur', resetPointer, options);
  canvas.addEventListener('focus', focus, options);
  canvas.addEventListener('blur', blur, options);
  canvas.addEventListener('keydown', key, options);

  return {
    setRows(next: readonly Batch[], ready: boolean) {
      const sorted = (ready ? [...next] : []).sort((a, b) => a.sequence < b.sequence ? -1 : 1);
      if (rows[0]?.sequence !== sorted[0]?.sequence && dryCount) {
        dry.clearRect(0, 0, width, height);
        dryCount = 0;
      }
      const newest = rows[rows.length - 1]?.sequence ?? 0n;
      const oldest = sorted[0]?.sequence;
      for (const sequence of arriving.keys()) {
        if (oldest === undefined || sequence < oldest) arriving.delete(sequence);
      }
      if (subscribed && ready) {
        const now = performance.now();
        for (const row of sorted) {
          if (row.sequence > newest && row.identity.toHexString() !== identity) arriving.set(row.sequence, now);
        }
      }
      subscribed = ready;
      rows = sorted;
      requestDraw();
    },
    setEnabled(next: boolean) {
      enabled = next;
      if (!enabled) {
        resetPointer();
        keyboard = false;
        wet = { points: [], started: 0 };
      }
      requestDraw();
    },
    dispose() {
      disposed = true;
      observer.disconnect();
      cancelAnimationFrame(frame);
      listeners.abort();
    },
  };
}
