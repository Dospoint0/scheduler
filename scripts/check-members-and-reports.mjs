import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'vite';

// Run against a fresh module on a disposable local database only. No real email is sent.
const server = new URL(process.env.MEMBER_CHECK_SERVER ?? 'http://127.0.0.1:3307');
const database = process.env.MEMBER_CHECK_DB ?? 'scheduler-members-test';
assert.ok(['127.0.0.1', 'localhost'].includes(server.hostname) && server.protocol === 'http:' &&
  server.pathname === '/' && !server.username && !server.password && !server.search && !server.hash);
assert.match(database, /^[a-z0-9-]+-test$/);
const vite = await createServer({ configFile: false, envFile: false, logLevel: 'error',
  server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true }, appType: 'custom' });
const clients = [];

function adminSql(query) {
  return execFileSync('spacetime', ['sql', '--no-config', '--server', server.origin, '--yes', database, query], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
const web = (token, path, body) => fetch(new URL(`/v1/database/${database}/${path}`, server), {
  method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000), body,
  headers: { Authorization: `Bearer ${token}`, ...(path.startsWith('call/') ? { 'Content-Type': 'application/json' } : {}) },
});
async function call(client, name, args = []) {
  const result = await web(client.token, `call/${name}`, JSON.stringify(args));
  assert.equal(result.status, 200, `${name} failed: ${await result.clone().text()}`);
  return result.json();
}

try {
  const { DbConnection } = await vite.ssrLoadModule('/src/module_bindings/index.ts');
  const connect = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket did not connect')), 10_000);
    DbConnection.builder().withUri(server.href).withDatabaseName(database)
      .onConnect((connection, identity, token) => {
        clearTimeout(timer);
        const client = { connection, identity: identity.toHexString(), token };
        clients.push(client);
        resolve(client);
      }).onConnectError((_ctx, error) => { clearTimeout(timer); reject(error); }).build();
  });
  const [guest, memberA, memberB, delivery] = await Promise.all([connect(), connect(), connect(), connect()]);
  const unique = randomUUID().slice(0, 8);
  const options = (id, more = {}) => ({ id: `${id}-${unique}`, name: 'Local test', durationMinutes: 30,
    days: new Uint8Array([0, 1]), inkEnabled: true, memberVoice: false, reportEmail: '', reportOffsetMinutes: 180, ...more });
  const create = (client, opts) => client.connection.procedures.createEventWithOptions(opts);
  const guestOpt = options('guest', { memberVoice: true });
  assert.match(await create(guest, guestOpt), /active membership/);
  assert.deepEqual(await call(guest, 'get_membership'), [false, 0]);
  const disabled = options('email', { reportEmail: `${unique}@example.test` });
  assert.match(await create(guest, disabled), /not configured/);

  const code = randomBytes(32);
  const hash = createHash('sha256').update(code).digest('hex');
  const codeHex = code.toString('hex');
  const provision = `INSERT INTO membership_account (id, code_hash, expires_at_micros, revoked) VALUES ('test-${unique}', '${hash}', ${(Date.now() + 3_600_000) * 1000}, false)`;
  assert.ok(!(await web(guest.token, 'sql', provision)).ok, 'guest SQL must not provision a membership');
  adminSql(provision);
  assert.ok(!(await web(guest.token, 'sql', 'SELECT * FROM membership_account')).ok, 'guest SQL must not read private accounts');
  assert.equal(await memberA.connection.procedures.signInMembership({ code: '0'.repeat(64) }), false);
  assert.equal(await memberA.connection.procedures.signInMembership({ code: codeHex }), true);
  assert.equal(await memberB.connection.procedures.signInMembership({ code: codeHex }), true);
  assert.deepEqual(await call(memberA, 'get_membership'), [true, 2]);
  const paid = options('paid', { memberVoice: true });
  assert.equal(await create(memberA, paid), '');
  await memberA.connection.reducers.joinSession({ eventId: paid.id });
  assert.deepEqual((await call(memberA, 'verify_voice_seat_with_entitlements', [paid.id, memberA.connection.connectionId.toHexString()])).slice(2), [15, 6]);
  assert.deepEqual(await call(guest, 'verify_voice_seat_with_entitlements', [paid.id, memberA.connection.connectionId.toHexString()]), ['', '', 0, 0]);
  assert.deepEqual(await call(memberB, 'get_membership'), [true, 1]);
  assert.equal(await create(memberB, options('paid2', { memberVoice: true })), '');
  assert.match(await create(memberA, options('paid3', { memberVoice: true })), /both membership voice credits/);
  const free = options('free');
  await guest.connection.reducers.createEvent(free);
  await guest.connection.reducers.joinSession({ eventId: free.id });
  assert.deepEqual((await call(guest, 'verify_voice_seat_with_entitlements', [free.id, guest.connection.connectionId.toHexString()])).slice(2), [5, 12]);
  await memberB.connection.reducers.signOutMembership({});
  assert.deepEqual(await call(memberB, 'get_membership'), [false, 0]);
  adminSql(`UPDATE membership_account SET revoked = true WHERE id = 'test-${unique}'`);
  assert.deepEqual(await call(memberA, 'get_membership'), [false, 0]);
  assert.deepEqual((await call(memberA, 'verify_voice_seat_with_entitlements', [paid.id, memberA.connection.connectionId.toHexString()])).slice(2), [15, 6]);
  console.log('PASS: manual accounts, private SQL, shared credits, revocation, and free/paid voice proofs');

  adminSql(`INSERT INTO report_delivery_service (id, identity) VALUES (1, 0x${delivery.identity})`);
  assert.equal(await call(guest, 'get_report_configuration'), true);
  assert.equal(await create(guest, disabled), '', 'failed creation must not leave an event');
  assert.match(await create(guest, options('bad-address', { reportEmail: 'send\nheader@example.test' })), /valid email address/);
  assert.match(await create(guest, options('second-same-address', { reportEmail: disabled.reportEmail })), /summary limit/);
  assert.deepEqual(await call(guest, 'claim_email_reports'), []);
  assert.ok(!(await web(guest.token, 'sql', 'SELECT * FROM email_report')).ok);
  let jobs = (await call(delivery, 'claim_email_reports')).map(JSON.parse);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].kind, 'verification');
  const reportId = jobs[0].reportId;
  assert.equal(await call(guest, 'confirm_email_report', [reportId]), false);
  assert.deepEqual(await call(delivery, 'claim_email_reports'), [], 'job must be leased');
  assert.equal(await call(delivery, 'finish_email_report', [jobs[0].jobId, jobs[0].leaseId, 'sent']), true);
  await guest.connection.reducers.joinSession({ eventId: disabled.id });
  await guest.connection.reducers.setDayAvailability({ eventId: disabled.id, dayIndex: 0, offsetMinutes: 180,
    segments: [{ startMinute: 180, durationMinutes: 90 }] });
  assert.equal(await call(delivery, 'confirm_email_report', [reportId]), true);
  assert.equal(await call(delivery, 'confirm_email_report', [reportId]), true, 'confirmation is idempotent');
  assert.deepEqual(await call(delivery, 'claim_email_reports'), [], 'report waits for expiry, not just opt-in');
  console.log('PASS: private email request, opt-in, deduplication, and outbox lease');

  if (process.env.MEMBER_CHECK_EXPIRY === '1') {
    guest.connection.disconnect();
    let summary;
    for (let attempt = 0; attempt < 74 && !summary; attempt++) {
      await delay(5_000);
      jobs = (await call(delivery, 'claim_email_reports')).map(JSON.parse);
      summary = jobs.find(job => job.kind === 'summary' && job.reportId === reportId);
    }
    assert.ok(summary, 'expected summary after event sweep');
    assert.equal(summary.snapshot.organizerOffsetMinutes, 180);
    assert.equal(summary.snapshot.votes.length, 1);
    assert.equal(summary.snapshot.votes[0].durationMinutes, 90);
    assert.ok(!('meetingName' in summary.snapshot));
    assert.equal(await call(delivery, 'finish_email_report', [summary.jobId, summary.leaseId, 'sent']), true);
    assert.equal(await call(delivery, 'confirm_email_report', [reportId]), false, 'successful send deletes report data');
    console.log('PASS: expiry snapshots the board before deletion and queues the summary');
  }
  adminSql('DELETE FROM report_delivery_service WHERE id = 1');
} finally {
  for (const { connection } of clients) connection.disconnect();
  await vite.close();
}
