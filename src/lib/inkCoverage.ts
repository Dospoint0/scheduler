import type { Identity } from 'spacetimedb';

const COLUMNS = 64;
const ROWS = 45;
const CELLS = COLUMNS * ROWS;
const COORDINATE_SCALE = 1000;
const BRUSH_RADIUS = 1.15;

interface StrokeBatch {
  sequence: bigint;
  identity: Identity;
  points: readonly number[];
}

/** Each grid cell belongs to the most recent participant to paint over its center. */
export function inkCoverage(batches: readonly StrokeBatch[]) {
  const grid = new Uint16Array(CELLS);
  const identities = [''];
  const inkIds = new Map<string, number>();

  for (const batch of [...batches].sort((a, b) => a.sequence < b.sequence ? -1 : 1)) {
    const identity = batch.identity.toHexString();
    let inkId = inkIds.get(identity);
    if (inkId === undefined) {
      inkId = identities.length;
      identities.push(identity);
      inkIds.set(identity, inkId);
    }
    for (let i = 0; i < batch.points.length; i += 2) {
      const centerX = batch.points[i] * COLUMNS / COORDINATE_SCALE - 0.5;
      const centerY = batch.points[i + 1] * ROWS / COORDINATE_SCALE - 0.5;
      const right = Math.min(COLUMNS - 1, Math.floor(centerX + BRUSH_RADIUS));
      const bottom = Math.min(ROWS - 1, Math.floor(centerY + BRUSH_RADIUS));
      for (let y = Math.max(0, Math.ceil(centerY - BRUSH_RADIUS)); y <= bottom; y++) {
        for (let x = Math.max(0, Math.ceil(centerX - BRUSH_RADIUS)); x <= right; x++) {
          if ((x - centerX) ** 2 + (y - centerY) ** 2 <= BRUSH_RADIUS ** 2) {
            grid[y * COLUMNS + x] = inkId;
          }
        }
      }
    }
  }

  const counts = new Uint16Array(identities.length);
  for (const cell of grid) counts[cell]++;
  return new Map(identities.slice(1).map((identity, index) => [identity, counts[index + 1] * 100 / CELLS]));
}
