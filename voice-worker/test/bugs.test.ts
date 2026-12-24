import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleBug } from '../src/bugs';

const origin = 'https://example.org';
const env = {
  VOICE_ALLOWED_ORIGIN: origin, BUG_REPORT_TO: 'bugs@example.org', REPORT_FROM_EMAIL: 'sender@example.org',
  RESEND_API_KEY: 'dummy', BUG_LIMIT: { limit: async () => ({ success: true }) },
};
const report = { app: 'scheduler', description: 'My issue', category: '', logs: '', id: crypto.randomUUID() };
function request(data = {}, source = origin, method = 'POST') {
  const json = JSON.stringify({ ...report, ...data });
  return new Request('https://api.example.org/bugs', {
    method, body: method === 'POST' ? json : undefined,
    headers: { Origin: source, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(json)) },
  });
}
test('bug reports only use configured sender and recipient, without HTML or reflection', async () => {
  for (const app of ['scheduler', 'spinal-board', 'wallprayer']) {
    const res = await handleBug(request({ app, to: 'other@example.org', logs: 'test log' }), env, async (_, init) => {
      const payload = JSON.parse(String(init?.body));
      assert.deepEqual(payload.to, [env.BUG_REPORT_TO]);
      assert.equal(payload.from, env.REPORT_FROM_EMAIL);
      assert.equal(payload.subject, '[' + app + '] Bug report');
      assert.equal(payload.html, undefined);
      assert.match(payload.text, /test log/);
      assert.equal(new Headers(init?.headers).get('Idempotency-Key'), 'bug/' + report.id);
      return new Response('');
    });
    assert.equal(res.status, 202);
    assert.equal(await res.text(), '');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), origin);
  }
});
test('bad origin, invalid fields, missing secrets and throttling never reach email', async () => {
  let calls = 0;
  const mail = async () => { calls++; return new Response(''); };
  assert.equal((await handleBug(request({}, origin, 'OPTIONS'), env, mail)).status, 204);
  assert.equal((await handleBug(request({}, 'https://other.example.org'), env, mail)).status, 403);
  for (const data of [{ app: 'other' }, { description: ' ' }, { logs: 'x'.repeat(8001) }, { id: 1 }]) {
    assert.equal((await handleBug(request(data), env, mail)).status, 400);
  }
  assert.equal((await handleBug(request({ logs: 'x'.repeat(40000) }), env, mail)).status, 413);
  assert.equal((await handleBug(request(), { ...env, BUG_REPORT_TO: '' }, mail)).status, 503);
  assert.equal((await handleBug(request(), { ...env, BUG_LIMIT: { limit: async () => ({ success: false }) } }, mail)).status, 429);
  assert.equal(calls, 0);
  assert.equal((await handleBug(request(), env, async () => new Response('', { status: 500 }))).status, 502);
});
