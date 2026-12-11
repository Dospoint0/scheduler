import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleMailConfirmation, MAIL_CONFIRM_PATH, renderSummaryEmail, runMailCron, type ReportSnapshot } from '../src/mail';

const env = {
  STDB_HTTP_URL: 'https://db.test', STDB_DATABASE: 'test-db', STDB_REPORT_TOKEN: 'private-db-test',
  RESEND_API_KEY: 'private-resend-test', REPORT_FROM_EMAIL: 'Scheduling <from@example.test>',
  REPORT_LINK_SECRET: 'not-a-real-secret-test-value-longer-than-32', REPORT_PUBLIC_URL: 'https://worker.test',
};
const clock = () => 100_000;
const snapshot: ReportSnapshot = {
  organizerOffsetMinutes: 330, slotDurationMinutes: 60, days: [0, 1, 2],
  votes: [
    { voterId: 'alice', dayIndex: 6, startMinute: 22 * 60, durationMinutes: 60, offsetMinutes: 210 },
    { voterId: 'alice', dayIndex: 6, startMinute: 22 * 60, durationMinutes: 90, offsetMinutes: 210 },
    { voterId: 'bob', dayIndex: 0, startMinute: 0, durationMinutes: 60, offsetMinutes: 330 },
    { voterId: 'carol', dayIndex: 0, startMinute: 30, durationMinutes: 30, offsetMinutes: 330 },
    { voterId: 'carol', dayIndex: 0, startMinute: 60, durationMinutes: 30, offsetMinutes: 330 },
    { voterId: 'dave', dayIndex: 2, startMinute: 12 * 60, durationMinutes: 90, offsetMinutes: 330 },
  ],
};

const baseJob = { jobId: '123:summary', leaseId: 'lease123', recipient: 'recipient@example.test', expiresAtMs: 200_000, reportId: 'report123' };
const summary = { ...baseJob, kind: 'summary', snapshot: { ...snapshot, meetingName: 'private-chat-or-name' } };
const verification = { ...baseJob, jobId: '123:verification', kind: 'verification', snapshot: summary.snapshot };

test('rolls votes across offsets/weekdays, merges adjacent runs, and counts distinct full-slot voters', () => {
  const { subject, text, attachments } = renderSummaryEmail(snapshot);
  assert.equal(attachments?.[0].filename, 'weekly-availability.csv');
  const csv = Buffer.from(attachments![0].content, 'base64').toString('utf8');
  assert.match(csv, /Monday,00:01,00:29,1,UTC\+05:30,60/);
  assert.doesNotMatch(csv, /alice|bob|carol|dave/);
  assert.equal(subject, 'Scheduling summary');
  assert.match(text, /UTC\+05:30/);
  assert.match(text, /Slot duration: 60 minutes/);
  assert.match(text, /Monday 00:00: 2 voters/);
  assert.match(text, /Monday 00:30: 2 voters/);
  assert.match(text, /Monday 00:01–00:29: 1 voter/);
  assert.match(text, /Wednesday 12:00–12:30: 1 voter/);
  assert.match(text, /Tuesday: 0 voters/);
  assert.doesNotMatch(text, /3 voters|alice|bob|carol|dave|Sunday/);
});

test('requires continuous coverage for a slot and limits candidates to selected start days', () => {
  const votes = [
    { voterId: 'voter', dayIndex: 6, startMinute: 23 * 60 + 30, durationMinutes: 30, offsetMinutes: 0 },
    { voterId: 'voter', dayIndex: 0, startMinute: 0, durationMinutes: 30, offsetMinutes: 0 },
  ];
  const { text } = renderSummaryEmail({ days: [6], organizerOffsetMinutes: 0, slotDurationMinutes: 60, votes });
  assert.match(text, /Sunday 23:30: 1 voter/);
  assert.match(renderSummaryEmail({ days: [6], organizerOffsetMinutes: 0, slotDurationMinutes: 61, votes }).text,
    /No availability covers a full slot/);
  assert.match(renderSummaryEmail({ days: [0], organizerOffsetMinutes: 0, slotDurationMinutes: 60, votes }).text,
    /No availability covers a full slot/);
});

function harness(jobs: unknown[], statuses = [200], finishStatus = 200) {
  const claims: unknown[] = [];
  const finishes: unknown[] = [];
  const sends: { body: Record<string, unknown>; idempotencyKey: string | null }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const args = JSON.parse(String(init?.body));
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error');
    if (url.hostname === 'api.resend.com') {
      assert.equal(url.href, 'https://api.resend.com/emails');
      assert.equal(headers.get('Authorization'), 'Bearer private-resend-test');
      sends.push({ body: args, idempotencyKey: headers.get('Idempotency-Key') });
      const status = statuses.shift();
      if (!status) throw new TypeError('simulated timeout');
      return new Response('provider body', { status });
    }
    assert.equal(headers.get('Authorization'), 'Bearer private-db-test');
    if (url.href === 'https://db.test/v1/database/test-db/call/claim_email_reports') {
      claims.push(args);
      return Response.json(jobs);
    }
    assert.equal(url.href, 'https://db.test/v1/database/test-db/call/finish_email_report');
    finishes.push(args);
    return Response.json(finishStatus === 200, { status: finishStatus });
  };
  return { fetcher, claims, finishes, sends };
}

test('claims and finishes with positional calls, sending plain text with no user data besides the recipient envelope', async () => {
  const { fetcher, claims, finishes, sends } = harness([JSON.stringify(summary)]);
  assert.deepEqual(await runMailCron(env, fetcher, clock), { sent: 1, retry: 0, drop: 0, errors: 0 });
  assert.deepEqual(claims, [[]]);
  assert.deepEqual(finishes, [['123:summary', 'lease123', 'sent']]);
  assert.match(sends[0].idempotencyKey!, /^scheduler-report\/[a-f0-9]{64}$/);
  assert.deepEqual(sends[0].body.to, ['recipient@example.test']);
  assert.equal(sends[0].body.from, env.REPORT_FROM_EMAIL);
  assert.equal('html' in sends[0].body, false);
  assert.doesNotMatch(String(sends[0].body.text), /private-chat-or-name|recipient@example.test|alice|report123/);
});

test('does not claim without credentials; empty claims do not send', async () => {
  const { fetcher, claims, sends } = harness([]);
  for (const key of ['RESEND_API_KEY', 'REPORT_FROM_EMAIL', 'STDB_REPORT_TOKEN'] as const) {
    await runMailCron({ ...env, [key]: undefined }, fetcher, clock);
  }
  assert.equal(claims.length, 0);
  await runMailCron(env, fetcher, clock);
  assert.deepEqual(claims, [[]]);
  assert.equal(sends.length, 0);
});

test('same idempotency key and contents on a retry under a new lease, never sends an expired job', async () => {
  const jobs = [JSON.stringify(summary)];
  const { fetcher, sends, finishes } = harness(jobs, [429, 200]);
  await runMailCron(env, fetcher, clock);
  jobs[0] = JSON.stringify({ ...summary, leaseId: 'lease456' });
  await runMailCron(env, fetcher, clock);
  jobs[0] = JSON.stringify({ ...summary, leaseId: 'lease789' });
  await runMailCron(env, fetcher, () => summary.expiresAtMs);
  assert.equal(sends.length, 2);
  assert.deepEqual(sends[0], sends[1]);
  assert.deepEqual(finishes, [['123:summary', 'lease123', 'retry'], ['123:summary', 'lease456', 'sent'], ['123:summary', 'lease789', 'drop']]);
});

test('drops bad payload and permanent provider errors; retries ambiguous network failures', async () => {
  const { fetcher, finishes } = harness([
    JSON.stringify({ ...summary, jobId: 'bad-snapshot', snapshot: { ...snapshot, days: [-1] } }),
    JSON.stringify({ ...summary, jobId: 'hard-bounce' }),
    JSON.stringify({ ...summary, jobId: 'network-error' }),
  ], [422]);
  await runMailCron(env, fetcher, clock);
  assert.deepEqual(finishes, [['bad-snapshot', 'lease123', 'drop'], ['hard-bounce', 'lease123', 'drop'], ['network-error', 'lease123', 'retry']]);
});

test('verification email contains no session details; GET never confirms, valid POST does', async () => {
  const { fetcher, sends } = harness([JSON.stringify(verification)]);
  await runMailCron(env, fetcher, clock);
  const text = String(sends[0].body.text);
  assert.doesNotMatch(text, /private-chat-or-name|recipient@example.test|UTC|Monday/);
  const confirmation = new URL(text.split('\n').find(line => line.startsWith('https://'))!);
  assert.equal(confirmation.pathname, MAIL_CONFIRM_PATH);
  assert.equal(confirmation.search, '');
  const proof = confirmation.hash.slice(1);
  assert.match(proof, /^report123\.[0-9a-f]{64}$/);

  const calls: unknown[] = [];
  let accepted = true;
  const confirm: typeof fetch = async (input, init) => {
    assert.equal(String(input), 'https://db.test/v1/database/test-db/call/confirm_email_report');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer private-db-test');
    calls.push(JSON.parse(String(init?.body)));
    return Response.json(accepted);
  };
  const get = await handleMailConfirmation(new Request(confirmation), env, confirm);
  assert.deepEqual(calls, []);
  assert.match(await get.text(), /<form[^>]+method="post"[^>]*>.*<button disabled>Confirm<\/button>/);
  assert.equal(get.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(get.headers.get('Cache-Control'), 'no-store');
  const post = (token: string) => handleMailConfirmation(new Request(confirmation, {
    method: 'POST', body: new URLSearchParams({ proof: token }),
  }), env, confirm);
  assert.equal((await post(proof.replace('report123', 'report124'))).status, 400);
  assert.deepEqual(calls, []);
  assert.equal((await post(proof)).status, 200);
  assert.deepEqual(calls, [['report123']]);
  accepted = false;
  assert.equal((await post(proof)).status, 400);
});

test('verification config is required, and an unacknowledged finish is reported as an error', async () => {
  const { fetcher, sends, finishes } = harness([JSON.stringify(verification)], [200], 503);
  const noLink = await runMailCron({ ...env, REPORT_LINK_SECRET: 'too-short' }, fetcher, clock);
  assert.equal(sends.length, 0);
  assert.deepEqual(finishes, [['123:verification', 'lease123', 'retry']]);
  assert.equal(noLink.errors, 1);
  const failedFinish = await runMailCron(env, fetcher, clock);
  assert.equal(sends.length, 1);
  assert.equal(failedFinish.errors, 1);
});
