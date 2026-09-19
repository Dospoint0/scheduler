/**
 * End-to-end check of the session layer against a live database.
 *
 *   node scripts/run-session-check.mjs
 *
 * This is deliberately not part of `run-checks.mjs`: it talks to maincloud and
 * creates then deletes a real event. It covers the parts a browser cannot show
 * you on its own — the twelve-seat cap, writes being gated on a seat, what a
 * kick actually removes, and the grace period that follows the last person out.
 *
 * Every client here connects anonymously, so each one is a distinct identity:
 * twelve of them take seats, the thirteenth is refused, the organiser kicks one,
 * and the room is left to the sweep at the end.
 *
 * The sweep runs five minutes after the room empties. Set
 * `SESSION_CHECK_EXPIRY_WAIT_MS` to a timeout in milliseconds to sit through it
 * and assert the session really is deleted.
 *
 * Point it somewhere else with `SPACETIMEDB_URI` and `SPACETIMEDB_DATABASE`,
 * e.g. `SPACETIMEDB_URI=ws://127.0.0.1:3000 SPACETIMEDB_DATABASE=my-test` to run
 * it against a local server instead of maincloud.
 */

import assert from 'node:assert/strict';

import { DbConnection, tables } from '../src/module_bindings/index.ts';

const URI = process.env.SPACETIMEDB_URI ?? 'wss://maincloud.spacetimedb.com';
const DATABASE = process.env.SPACETIMEDB_DATABASE ?? 'naifs-scheduler';
const SEATS = 12;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Client {
  conn: DbConnection;
  identity: string;
}

function connect(): Promise<Client> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('connect timed out')), 30000);
    let conn: DbConnection;
    conn = DbConnection.builder()
      .withUri(URI)
      .withDatabaseName(DATABASE)
      .withToken(undefined)
      .onConnect((_ctx: unknown, identity: { toHexString(): string }) => {
        clearTimeout(timer);
        resolve({ conn, identity: identity.toHexString() });
      })
      .onConnectError((_ctx: unknown, error: Error) => {
        clearTimeout(timer);
        reject(error);
      })
      .build();
  });
}

function subscribe(client: Client): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('subscription timed out')), 30000);
    client.conn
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
}

/** Polls until `probe` returns something truthy, so we never race the socket. */
async function until<T>(label: string, probe: () => T | null | undefined, timeoutMs = 20000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value !== null && value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await wait(150);
  }
}

const seatsIn = (client: Client, eventId: string) =>
  [...client.conn.db.sessionConnection.iter()].filter((row) => row.eventId === eventId);

const votesIn = (client: Client, eventId: string) =>
  [...client.conn.db.availability.iter()].filter((row) => row.eventId === eventId);

const peopleIn = (client: Client, eventId: string) =>
  [...client.conn.db.participant.iter()].filter((row) => row.eventId === eventId);

async function main() {
  const eventId = `selftest-${Date.now()}`;
  const clients: Client[] = [];

  const creator = await connect();
  clients.push(creator);
  await subscribe(creator);

  await creator.conn.reducers.createEvent({
    id: eventId,
    name: 'Session self test',
    durationMinutes: 60,
    days: new Uint8Array([0, 1, 2]),
  });
  const created = await until('the new event', () =>
    [...creator.conn.db.event.iter()].find((row) => row.id === eventId)
  );
  assert.deepEqual([...created.days], [0, 1, 2], 'the event should cover exactly the chosen days');
  assert.equal(created.creator.toHexString(), creator.identity, 'the creator should be recorded');
  console.log(`event ${eventId} created with days ${[...created.days].join(',')}`);

  // A write before taking a seat must be refused; the cap is worthless otherwise.
  await assert.rejects(
    () =>
      creator.conn.reducers.setDayAvailability({
        eventId,
        dayIndex: 0,
        offsetMinutes: 0,
        segments: [{ startMinute: 0, durationMinutes: 60 }],
      }),
    /join the session/,
    'voting without a seat should be refused'
  );
  console.log('write without a seat refused');

  await creator.conn.reducers.joinSession({ eventId });
  for (let index = 1; index < SEATS; index += 1) {
    const client = await connect();
    clients.push(client);
    await subscribe(client);
    await client.conn.reducers.joinSession({ eventId });
  }
  await until(`${SEATS} seats taken`, () => (seatsIn(creator, eventId).length === SEATS ? true : null));
  console.log(`${SEATS} seats taken`);

  const latecomer = await connect();
  clients.push(latecomer);
  await subscribe(latecomer);
  await assert.rejects(
    () => latecomer.conn.reducers.joinSession({ eventId }),
    /session full/,
    'the thirteenth person should be refused'
  );
  console.log('thirteenth person refused with "session full"');

  // A seated person can vote.
  const voter = clients[1];
  await voter.conn.reducers.setDayAvailability({
    eventId,
    dayIndex: 0,
    offsetMinutes: 0,
    segments: [{ startMinute: 540, durationMinutes: 60 }],
  });
  await until('the vote', () => (votesIn(creator, eventId).length === 1 ? true : null));
  assert.equal(peopleIn(creator, eventId).length, SEATS, 'every seat should have a participant row');
  console.log('vote stored, participant rows match seats');

  // The organiser kicks the voter: their vote, their row and their seat all go.
  await creator.conn.reducers.kickParticipant({
    eventId,
    identity: voter.conn.identity,
  });
  await until('the kick', () => (votesIn(creator, eventId).length === 0 ? true : null));
  await until('the removed participant row', () =>
    peopleIn(creator, eventId).some((row) => row.identity.toHexString() === voter.identity)
      ? null
      : true
  );
  assert.equal(seatsIn(creator, eventId).length, SEATS - 1, 'the kicked seat should be released');
  console.log('kick cleared the vote, the row and the seat');

  await assert.rejects(
    () =>
      voter.conn.reducers.setDayAvailability({
        eventId,
        dayIndex: 0,
        offsetMinutes: 0,
        segments: [{ startMinute: 540, durationMinutes: 60 }],
      }),
    /join the session/,
    'a removed person should not be able to write until they rejoin'
  );
  await voter.conn.reducers.joinSession({ eventId });
  await until('the rejoin', () => (seatsIn(creator, eventId).length === SEATS ? true : null));
  console.log('a removed person can take a seat again');

  // Emptying the room starts a countdown rather than deleting anything, so a
  // reload does not throw the session away.
  for (const client of clients) client.conn.disconnect();
  const watcher = await connect();
  await subscribe(watcher);
  const emptied = await until('the session to be marked empty', () => {
    const row = [...watcher.conn.db.event.iter()].find((entry) => entry.id === eventId);
    return row && row.emptySince !== undefined ? row : null;
  });
  assert.equal(
    seatsIn(watcher, eventId).length,
    0,
    'every seat in this event should be given up'
  );
  console.log(`session kept, countdown started at ${emptied.emptySince?.microsSinceUnixEpoch}`);

  // The sweep itself is deliberately slow, so watching it happen is opt-in.
  const waitMs = Number(process.env.SESSION_CHECK_EXPIRY_WAIT_MS ?? 0);
  if (waitMs > 0) {
    await until(
      'the sweep to end the session',
      () => ([...watcher.conn.db.event.iter()].some((row) => row.id === eventId) ? null : true),
      waitMs
    );
    assert.equal(votesIn(watcher, eventId).length, 0, 'votes should go with it');
    assert.equal(peopleIn(watcher, eventId).length, 0, 'people should go with it');
    console.log('sweep deleted the event, its votes and its people');
  } else {
    console.log('run with SESSION_CHECK_EXPIRY_WAIT_MS=420000 to watch the sweep end it');
  }

  watcher.conn.disconnect();
  console.log('session checks passed');
}

await main();
process.exit(0);
