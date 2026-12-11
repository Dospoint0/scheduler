import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import { DbConnection } from '../src/module_bindings/index.ts';

const uri = process.env.SPACETIMEDB_URI;
const database = process.env.SPACETIMEDB_DATABASE;
const site = process.env.CHAT_TEST_SITE;
if (!uri || !database || !/(?:^|-)(?:local|staging|test)(?:-|$)/.test(database) || !site) {
  throw new Error('Set SPACETIMEDB_URI, a local/staging/test SPACETIMEDB_DATABASE, and CHAT_TEST_SITE.');
}

const eventId = `chat-browser-${Date.now()}`;
const creator = await new Promise<DbConnection>((resolve, reject) => {
  const timeout = setTimeout(() => reject(new Error('Test database connection timed out')), 15_000);
  DbConnection.builder().withUri(uri).withDatabaseName(database).onConnect((conn) => {
    clearTimeout(timeout);
    resolve(conn);
  }).onConnectError((_ctx, error) => {
    clearTimeout(timeout);
    reject(error);
  }).build();
});

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const voice = (page: Page) => page.getByRole('region', { name: 'Voice chat' });
const clock = async (page: Page) => {
  const value = (await voice(page).getByLabel('Voice time remaining').innerText()).split(':').map(Number);
  assert.equal(value.length, 2);
  return value[0] * 60 + value[1];
};
const active = (page: Page) => voice(page).getByText('Voice call in progress.').waitFor({ timeout: 35_000 });
const waiting = (page: Page) => voice(page).getByText('Waiting for another member. The timer is paused.').waitFor({ timeout: 20_000 });

try {
  await creator.reducers.createEvent({ id: eventId, name: 'Browser chat self-test', durationMinutes: 60, days: new Uint8Array([0]) });
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  try {
    const contextA = await browser.newContext({ permissions: ['microphone'] });
    const contextB = await browser.newContext({ permissions: ['microphone'] });
    const [a, b] = await Promise.all([contextA.newPage(), contextB.newPage()]);
    const eventUrl = new URL(`event/${eventId}`, `${site.replace(/\/+$/, '')}/`).href;
    await Promise.all([a.goto(eventUrl), b.goto(eventUrl)]);
    await a.getByRole('textbox', { name: 'Message' }).fill('Hello from browser A');
    await button(a, 'Send').click();
    await b.getByText('Hello from browser A', { exact: true }).waitFor();
    if (process.env.CHAT_TEST_TEXT_ONLY === '1') {
      console.log('Browser text chat checks passed');
    } else {
      await checkVoice(a, b);
    }
  } finally {
    await browser.close();
  }
} finally {
  creator.disconnect();
}

async function checkVoice(a: Page, b: Page) {
  await button(a, 'Join voice').click();
  await waiting(a);
  await a.waitForTimeout(1_200);
  assert.equal(await clock(a), 300, 'the solo lobby should not use call time');

  await button(b, 'Join voice').click();
  await Promise.all([active(a), active(b)]);
  await button(a, 'Unmute microphone').click({ timeout: 15_000 });
  await button(a, 'Mute microphone').waitFor();
  await voice(b).locator('audio').waitFor({ state: 'attached', timeout: 15_000 });
  await button(a, 'Mute microphone').click();
  await a.waitForTimeout(3_000);
  assert.ok(await clock(a) < 300, 'two media connections should use call time');
  await button(b, 'Leave voice').click();
  await waiting(a);
  const paused = await clock(a);
  assert.ok(paused > 0 && paused < 300);
  await a.waitForTimeout(1_400);
  assert.equal(await clock(a), paused, 'clock must stay paused below two');
  await button(b, 'Join voice').click();
  await Promise.all([active(a), active(b)]);
  assert.ok(await clock(a) <= paused, 'a new room generation must not reset the meeting budget');
  console.log('Browser media, pause, and resume checks passed');

  if (process.env.CHAT_TEST_FULL_BUDGET === '1') {
    await voice(a).getByText('This meeting has used its five minutes of voice chat.').waitFor({ timeout: 320_000 });
    await voice(b).getByText('This meeting has used its five minutes of voice chat.').waitFor({ timeout: 20_000 });
    assert.equal(await clock(a), 0);
    assert.ok(await button(a, 'Join voice').isDisabled());
    await a.getByRole('textbox', { name: 'Message' }).fill('Text still works');
    await button(a, 'Send').click();
    await b.getByText('Text still works', { exact: true }).waitFor();
    console.log('Five-minute cutoff and post-call text checks passed');
  }
}
