/**
 * End-to-end check of the abuse limits and the input bounds.
 *
 *   node scripts/run-limit-check.mjs
 *
 * Like `check-session.mts`, this is opt-in and separate from `run-checks.mjs`:
 * it talks to a real database and deliberately fills up an identity's
 * allowance. It leaves ten throwaway events behind, which the sweep ends five
 * minutes later.
 *
 * Point it at a local server while changing the constants:
 *
 *   SPACETIMEDB_URI=ws://127.0.0.1:3000 SPACETIMEDB_DATABASE=my-test \
 *     node scripts/run-limit-check.mjs
 *
 * The hourly/daily windows are not exercised here: with the shipped constants
 * that would take 50 and 200 creations. Lower the constants in a scratch copy
 * of the module to test those.
 */

import assert from 'node:assert/strict';

import { DbConnection, tables } from '../src/module_bindings/index.ts';

const URI = process.env.SPACETIMEDB_URI ?? 'wss://maincloud.spacetimedb.com';
const DATABASE = process.env.SPACETIMEDB_DATABASE ?? 'naifs-scheduler';

/** Mirrors the module's constants; the module is the authority, this is a probe. */
const ACTIVE_EVENT_LIMIT = 10;
const MAX_SEGMENTS_PER_DAY = 96;
const MAX_SEGMENTS_PER_REQUEST = 256;

/** The one sentence a client may see when a limit refuses work. */
const SERVICE_UNAVAILABLE = 'Server is temporarily unavailable. Please try again later.';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(label: string, probe: () => T | null | undefined, timeoutMs = 20000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value !== null && value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await wait(150);
  }
}

async function main() {
  let conn!: DbConnection;
  const identity = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('connect timed out')), 30000);
    conn = DbConnection.builder()
      .withUri(URI)
      .withDatabaseName(DATABASE)
      .withToken(undefined)
      .onConnect((_ctx: unknown, who: { toHexString(): string }) => {
        clearTimeout(timer);
        resolve(who.toHexString());
      })
      .onConnectError((_ctx: unknown, error: Error) => {
        clearTimeout(timer);
        reject(error);
      })
      .build();
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('subscription timed out')), 30000);
    conn
      .subscriptionBuilder()
      .onApplied(() => {
        clearTimeout(timer);
        resolve();
      })
      .onError((_ctx: unknown, error: Error) => {
        clearTimeout(timer);
        reject(error);
      })
      .subscribe([tables.event, tables.availability, tables.participant, tables.sessionConnection]);
  });
  console.log(`connected as ${identity}`);

  // The counters are private, so a client must not be able to subscribe to
  // them even by naming the table in a raw query.
  const privateSubError = await new Promise<Error | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), 10000);
    conn
      .subscriptionBuilder()
      .onApplied(() => {
        clearTimeout(timer);
        resolve(null);
      })
      .onError((_ctx: unknown, error: Error) => {
        clearTimeout(timer);
        resolve(error);
      })
      .subscribe(['SELECT * FROM event_creation_limit']);
  });
  assert.ok(privateSubError !== null, 'subscribing to the rate-limit table should be refused');
  console.log(`the rate-limit table is not subscribable: ${privateSubError.message.split('\n')[0]}`);

  const stamp = Date.now();
  const firstId = `limitcheck-${stamp}`;
  await conn.reducers.createEvent({
    id: firstId,
    name: 'Limit check',
    durationMinutes: 60,
    days: new Uint8Array([0]),
  });
  await until('the first event', () =>
    [...conn.db.event.iter()].some((row) => row.id === firstId) ? true : null
  );
  console.log('a normal creation succeeds');

  await conn.reducers.joinSession({ eventId: firstId });
  await until('a seat', () =>
    [...conn.db.sessionConnection.iter()].some((row) => row.eventId === firstId) ? true : null
  );

  // A seat is required for this reducer, so every case below is a real write.
  const tooManySegments = Array.from({ length: MAX_SEGMENTS_PER_REQUEST + 4 }, (_, index) => ({
    startMinute: index * 2,
    durationMinutes: 1,
  }));
  await assert.rejects(
    () =>
      conn.reducers.setDayAvailability({
        eventId: firstId,
        dayIndex: 0,
        offsetMinutes: 0,
        segments: tooManySegments,
      }),
    new RegExp(`at most ${MAX_SEGMENTS_PER_REQUEST} segments`),
    'an oversized batch of segments should be refused'
  );
  console.log(`a batch of ${tooManySegments.length} segments is refused`);

  // Five minutes apart, so nothing merges: 100 runs means 100 rows.
  const tooManyRuns = Array.from({ length: MAX_SEGMENTS_PER_DAY + 4 }, (_, index) => ({
    startMinute: index * 10,
    durationMinutes: 5,
  }));
  await assert.rejects(
    () =>
      conn.reducers.setDayAvailability({
        eventId: firstId,
        dayIndex: 0,
        offsetMinutes: 0,
        segments: tooManyRuns,
      }),
    new RegExp(`at most ${MAX_SEGMENTS_PER_DAY} separate runs`),
    'more runs than a day can hold should be refused'
  );
  console.log(`a day of ${tooManyRuns.length} separate runs is refused`);

  const allowedRuns = Array.from({ length: MAX_SEGMENTS_PER_DAY }, (_, index) => ({
    startMinute: index * 15,
    durationMinutes: 5,
  }));
  await conn.reducers.setDayAvailability({
    eventId: firstId,
    dayIndex: 0,
    offsetMinutes: 0,
    segments: allowedRuns,
  });
  const stored = await until('the stored runs', () => {
    const rows = [...conn.db.availability.iter()].filter((row) => row.eventId === firstId);
    return rows.length === MAX_SEGMENTS_PER_DAY ? rows : null;
  });
  assert.equal(stored.length, MAX_SEGMENTS_PER_DAY, 'every allowed run should be stored');
  console.log(`${MAX_SEGMENTS_PER_DAY} runs are accepted and stored`);

  // Fill the allowance, then confirm the refusal is generic.
  const created = [firstId];
  let refusal: unknown = null;
  for (let attempt = created.length; attempt < ACTIVE_EVENT_LIMIT + 2 && refusal === null; attempt += 1) {
    const id = `limitcheck-${stamp}-${attempt}`;
    try {
      await conn.reducers.createEvent({
        id,
        name: 'Limit check',
        durationMinutes: 60,
        days: new Uint8Array([0]),
      });
      created.push(id);
    } catch (error) {
      refusal = error;
    }
  }

  assert.ok(refusal !== null, `creation should have been refused after ${ACTIVE_EVENT_LIMIT} events`);
  const message = refusal instanceof Error ? refusal.message : String(refusal);
  assert.equal(created.length, ACTIVE_EVENT_LIMIT, 'exactly the allowance should have been created');
  assert.ok(
    message.includes(SERVICE_UNAVAILABLE),
    `the refusal should be the generic sentence, got: ${message}`
  );
  assert.ok(
    !/limit|quota|hour|daily|capacity/i.test(message),
    `the refusal must not describe the limit, got: ${message}`
  );
  console.log(`creation refused after ${created.length} live events, with no detail: "${message}"`);

  const mine = [...conn.db.event.iter()].filter((row) => row.creator.toHexString() === identity);
  assert.equal(mine.length, ACTIVE_EVENT_LIMIT, 'the refusal should not have created a row');
  console.log('the refused call left no event behind');

  conn.disconnect();
  console.log('limit checks passed');
}

await main();
process.exit(0);
