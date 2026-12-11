import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { AccessToken, TokenVerifier } from 'livekit-server-sdk';
import { livekit, webhookReceiver } from '../src/livekit';

const env = { LIVEKIT_URL: 'wss://example.test', LIVEKIT_API_KEY: 'synthetic-test-key', LIVEKIT_API_SECRET: 'synthetic-not-a-credential' };

test('join credentials expire in 20s and bind one identity and generation without any media/data grants', async () => {
  const { url, token } = await livekit(env).credentials('voice.room.current-generation', 'member-id');
  const claims = await new TokenVerifier(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET).verify(token);
  const { exp, nbf, sub } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
  assert.equal(url, env.LIVEKIT_URL);
  assert.equal(sub, 'member-id');
  assert.equal(exp - nbf, 20);
  assert.deepEqual(claims.video, {
    room: 'voice.room.current-generation', roomJoin: true, canPublish: false, canSubscribe: false,
    canPublishData: false, canPublishSources: ['microphone'], canUpdateOwnMetadata: false,
  });
});

test('webhook signature authenticates the original body and rejects partially configured dedicated keypairs', async () => {
  const payload = JSON.stringify({ event: 'room_finished', room: { name: 'test-room' }, createdAt: '123' });
  const auth = new AccessToken(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, { ttl: 20 });
  auth.sha256 = createHash('sha256').update(payload).digest('base64');
  const jwt = await auth.toJwt();
  const receiver = webhookReceiver(env)!;
  assert.equal((await receiver.receive(payload, jwt)).room?.name, 'test-room');
  await assert.rejects(receiver.receive(payload, 'invalid-signature'));
  await assert.rejects(receiver.receive(payload.replace('test-room', 'other-room'), jwt));
  assert.equal(webhookReceiver({ ...env, LIVEKIT_WEBHOOK_API_KEY: 'unpaired' }), undefined);
});

test('LiveKit room creation forwards the resolved participant cap', async t => {
  const calls: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).pathname, '/twirp/livekit.RoomService/CreateRoom');
    calls.push(JSON.parse(init.body as string));
    return Response.json({});
  });
  await livekit(env).create('paid', 6);
  await livekit(env).create('free', 12);
  assert.deepEqual(calls, [
    { name: 'paid', emptyTimeout: 30, departureTimeout: 3, maxParticipants: 6 },
    { name: 'free', emptyTimeout: 30, departureTimeout: 3, maxParticipants: 12 },
  ]);
});
