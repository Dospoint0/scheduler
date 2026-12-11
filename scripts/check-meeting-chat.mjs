import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createServer } from 'vite';

// Run against a module published to a disposable local database:
//   node scripts/check-meeting-chat.mjs
// For an explicitly designated staging database, set MEETING_CHAT_CHECK_URI,
// MEETING_CHAT_CHECK_DB (a name containing a staging segment), and
// MEETING_CHAT_CHECK_ALLOW_STAGING=1. No .env files are read.
// MEETING_CHAT_CHECK_EXPIRY=1 additionally waits for the five-minute sweep.
const url = new URL(process.env.MEETING_CHAT_CHECK_URI ?? 'http://127.0.0.1:3019');
const database = process.env.MEETING_CHAT_CHECK_DB ?? 'chat-voice-check';
const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
assert.ok(/^[a-z0-9-]+$/.test(database), 'Use a disposable database name, not an identity or path');
assert.ok(database !== 'naifs-scheduler', 'Will not run against production');
assert.ok(!url.username && !url.password && url.pathname === '/' && !url.search && !url.hash, 'Pass a server origin');
assert.ok(
  loopback ? ['http:', 'https:'].includes(url.protocol) : url.protocol === 'https:' &&
    process.env.MEETING_CHAT_CHECK_ALLOW_STAGING === '1' && /(^|-)staging(-|$)/.test(database),
  'Use loopback, or explicitly opt into an HTTPS staging database with a staging name'
);

const vite = await createServer({
  configFile: false,
  envFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
  appType: 'custom',
  logLevel: 'error',
});
const clients = [];

async function until(label, test, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (test()) return;
    await sleep(50);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

try {
  const { DbConnection, tables } = await vite.ssrLoadModule('/src/module_bindings/index.ts');
  const connect = (token) => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('WebSocket connect timed out')), 15_000);
    DbConnection.builder().withUri(url.href).withDatabaseName(database).withToken(token)
      .onConnect((conn, identity, bearer) => {
        const client = { conn, identity, bearer };
        clients.push(client);
        clearTimeout(timeout);
        resolve(client);
      }).onConnectError((_, err) => { clearTimeout(timeout); reject(err); }).build();
  });
  const owner = await connect();
  const guest = await connect();
  const secondTab = await connect(guest.bearer);
  const eventId = `chat-check-${randomUUID()}`;
  const otherEventId = `${eventId}-other`;
  const stream = tables.meetingChat.where(row => row.eventId.eq(eventId));
  const eventStream = tables.event.where(row => row.id.eq(eventId));
  const subscribe = (client, query) => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Subscription timed out')), 15_000);
    client.conn.subscriptionBuilder()
      .onApplied(() => { clearTimeout(timeout); resolve(); })
      .onError((_, err) => { clearTimeout(timeout); reject(err); }).subscribe(query);
  });
  const event = () => [...owner.conn.db.event.iter()].find(row => row.id === eventId);
  const post = ({ conn }, body) => conn.reducers.sendMeetingChat({ eventId, body });
  const join = ({ conn }, id = eventId) => conn.reducers.joinSession({ eventId: id });
  const create = id => owner.conn.reducers.createEvent({ id, name: 'Chat smoke test', durationMinutes: 30, days: [0] });
  const messages = ({ conn }) => [...conn.db.meetingChat.iter()].sort((a, b) => a.id < b.id ? -1 : 1);
  const auth = bearer => ({ Authorization: `Bearer ${bearer}` });
  const proof = async (bearer, { conn }, id = eventId) => {
    const response = await fetch(new URL(`/v1/database/${database}/call/verify_voice_seat`, url), {
      method: 'POST',
      headers: { ...auth(bearer), 'Content-Type': 'application/json' },
      body: JSON.stringify([id, conn.connectionId.toHexString()]),
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const denied = ['', ''];

  await Promise.all([subscribe(owner, [stream, eventStream]), subscribe(guest, stream), subscribe(secondTab, stream)]);
  await create(eventId);
  await create(otherEventId);
  await until('event', event);
  const originalCreatedAt = event().createdAt.microsSinceUnixEpoch.toString();
  await assert.rejects(post(owner, 'unseated'), /join the meeting/i);
  await join(owner);
  await assert.rejects(post(owner, '   '), /enter a message/i);
  await assert.rejects(post(owner, 'x'.repeat(501)), /enter a message/i);
  await post(owner, '  hello  ');
  await assert.rejects(post(owner, 'too soon'), /wait a second/i);
  await until('owner message', () => messages(owner)[0]?.body === 'hello');
  const privateRows = await fetch(new URL(`/v1/database/${database}/sql`, url), {
    method: 'POST', headers: auth(guest.bearer), body: 'SELECT * FROM chat_message',
    signal: AbortSignal.timeout(10_000), redirect: 'error',
  });
  assert.ok([400, 403].includes(privateRows.status), `expected private table denial, got ${privateRows.status}`);
  assert.equal(messages(guest).length, 0);
  await join(guest, otherEventId);
  await assert.rejects(post(guest, 'wrong room'), /join the meeting/i);
  assert.deepEqual(await proof(guest.bearer, guest), denied);
  assert.equal(messages(guest).length, 0);
  await join(guest);
  await until('guest history on both tabs', () => messages(guest).length === 1 && messages(secondTab).length === 1);
  await assert.rejects(post(secondTab, 'unseated tab'), /join the meeting/i);
  assert.deepEqual(await proof(guest.bearer, guest), [guest.identity.toHexString(), originalCreatedAt]);
  assert.deepEqual(await proof(guest.bearer, secondTab), denied);
  assert.deepEqual(await proof(owner.bearer, guest), denied);
  await join(secondTab);
  await post(guest, 'guest message');
  await assert.rejects(post(secondTab, 'rate shared across tabs'), /wait a second/i);
  await owner.conn.reducers.kickParticipant({ eventId, identity: guest.identity });
  await until('history removed from both kicked tabs', () => messages(guest).length === 0 && messages(secondTab).length === 0);
  assert.deepEqual(await proof(guest.bearer, guest), denied);
  await assert.rejects(post(secondTab, 'kicked'), /join the meeting/i);
  console.log('PASS: private data, live/cross-room reads and writes, validation, shared rate limit, seat proof, kick revocation');

  const others = await Promise.all(Array.from({ length: 11 }, () => connect()));
  await Promise.all(others.map(client => join(client)));
  // 2 existing + 8 waves of 12 + 3 = 101. Poll the stream rather than
  // assuming reducer confirmations on other sockets acknowledge this view.
  const senders = [owner, ...others];
  for (let wave = 0; wave < 9; wave++) {
    await sleep(1100);
    await Promise.all((wave < 8 ? senders : senders.slice(0, 3))
      .map((client, i) => post(client, `wave ${wave} message ${i}`)));
    await until(`chat wave ${wave}`, () => {
      const rows = messages(owner);
      return wave < 8 ? rows.length === 2 + 12 * (wave + 1) :
        rows.length === 100 && rows.filter(row => row.body.startsWith('wave 8')).length === 3;
    });
  }
  assert.equal(messages(owner)[0].body, 'guest message');
  console.log('PASS: the latest 100 of 101 messages are retained');

  if (process.env.MEETING_CHAT_CHECK_EXPIRY === '1') {
    await join(owner, otherEventId);
    for (const client of others) client.conn.disconnect();
    await until('five-minute event sweep', () => !event(), 360_000);
    await create(eventId);
    await join(owner);
    await until('new event incarnation', () => Boolean(event()) && event().createdAt.microsSinceUnixEpoch.toString() !== originalCreatedAt);
    assert.equal(messages(owner).length, 0);
    assert.deepEqual(await proof(owner.bearer, owner), [owner.identity.toHexString(), event().createdAt.microsSinceUnixEpoch.toString()]);
    console.log('PASS: event sweep deletes chat and recreating the slug yields a new voice incarnation');
  }
} finally {
  for (const { conn } of clients) if (conn.isActive) conn.disconnect();
  await vite.close();
}
