import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOOTSTRAP_MS, BUDGET_MS, Conflict, PAID_ROOM_GENERATION_LIMIT, Session, voiceLimits,
  type Action, type Actor, type Member, type Provider, type State, type VoiceLimits } from '../src/session';

const free = { minutes: 5, seats: 12 } as const;
const paid = { minutes: 15, seats: 6 } as const;

const actor = (id: string): Actor => ({ identity: id, connectionId: `connection-${id}`, intentId: `intent-${id}` });
const a = actor('a'), b = actor('b'), c = actor('c');
const member = (id: string, active = true, sid = `${id}-sid`): Member => ({ identity: id, sid, active });
function fixture(limits: VoiceLimits = free, initial?: State) {
  let now = 1_000_000;
  let gen = 0;
  let stored = initial;
  let wakeAt: number | undefined;
  let members: Member[] = [];
  let lists = 0;
  let rejectDelete = false;
  let rejectList = false;
  const created: string[] = [], removed: string[] = [], audio: string[] = [], kicks: string[] = [];
  const maxParticipants: number[] = [];
  const provider: Provider = {
    create: async (room, max) => { created.push(room); maxParticipants.push(max); },
    remove: async room => { if (rejectDelete) throw new Error(); removed.push(room); members = []; },
    kick: async (_room, identity) => { kicks.push(identity); members = members.filter(m => m.identity !== identity); },
    members: async () => { lists++; if (rejectList) throw new Error(); return members; },
    enableAudio: async (_room, identity) => { audio.push(identity); },
    credentials: async (room, identity) => ({ url: 'wss://example.test', token: `${room}/${identity}` }),
  };
  const make = (proof = limits) => {
    const s = new Session({ load: async () => structuredClone(stored), save: async (v, when) => {
      stored = structuredClone(v);
      wakeAt = when;
    } }, provider, 'route', () => now, () => `generation-${++gen}`);
    return { alarm: () => s.alarm(), webhook: s.webhook.bind(s),
      request: (action: Action, actor: Actor) => s.request(action, actor, proof) };
  };
  return { make, session: make(), state: () => structuredClone(stored), maxParticipants,
    created, removed, audio, kicks, setMembers: (m: Member[]) => { members = m; },
    now: () => now, lists: () => lists, advance: (ms: number) => { now += ms; }, wakeAt: () => wakeAt,
    rejectDelete: (reject: boolean) => { rejectDelete = reject; }, rejectList: () => { rejectList = true; } };
}

async function activate(f: ReturnType<typeof fixture>) {
  await f.session.request('join', a);
  await f.session.request('join', b);
  f.setMembers([member('a'), member('b')]);
  await f.session.alarm();
  assert.equal((await f.session.request('status', a)).phase, 'active');
}

test('a solo lobby and duplicate seat never provision or spend; other tabs cannot obtain credentials', async () => {
  const f = fixture();
  const lobby = await f.session.request('join', a);
  assert.equal(lobby.phase, 'lobby');
  assert.equal(lobby.room, undefined);
  assert.equal(lobby.remainingMs, BUDGET_MS);
  assert.equal(lobby.totalMs, BUDGET_MS);
  const otherTab = { ...a, intentId: 'other' };
  await assert.rejects(f.session.request('join', otherTab), Conflict);
  assert.equal(f.created.length, 0);
  assert.equal((await f.session.request('leave', otherTab)).joined, false);
  await f.session.request('join', b);
  assert.equal((await f.session.request('status', otherTab)).room, undefined);
  assert.equal((await f.session.request('status', c)).room, undefined);
  assert.ok((await f.session.request('status', a)).room);
});

test('distinct ACTIVE members, not seat intents, JOINING state, or duplicate identities, start audio; abandoned bootstrap times out', async () => {
  const f = fixture();
  await f.session.request('join', a);
  const connecting = await f.session.request('join', b);
  assert.equal(connecting.phase, 'connecting');
  assert.equal(connecting.remainingMs, BUDGET_MS);
  f.setMembers([member('a'), member('a', true, 'duplicate'), member('b', false)]);
  await f.session.alarm();
  assert.deepEqual(f.audio, []);
  f.advance(BOOTSTRAP_MS);
  await f.make().alarm();
  const status = await f.session.request('status', a);
  assert.equal(status.phase, 'idle');
  assert.equal(status.remainingMs, BUDGET_MS);
  assert.equal(status.room, undefined);
  assert.deepEqual(f.removed, f.created);
});

test('signed departure preserves the remainder and surviving lobby intent; stale webhook cannot affect a new generation', async () => {
  const f = fixture();
  await activate(f);
  assert.deepEqual(f.audio, ['a', 'b']);
  const started = f.now();
  f.advance(34_000);
  const old = f.created[0];
  await f.make().webhook({ room: old, event: 'participant_left', identity: 'b', sid: 'b-sid', atMs: started + 32_000 });
  const lobby = await f.session.request('status', a);
  assert.equal(lobby.phase, 'lobby');
  assert.equal(lobby.joined, true);
  assert.equal(lobby.room, undefined);
  assert.equal(lobby.remainingMs, 268_000);
  await f.session.request('join', c);
  assert.notEqual(f.created[1], old);
  await f.session.webhook({ room: old, event: 'room_finished' });
  assert.equal((await f.session.request('status', a)).phase, 'connecting');
  assert.deepEqual(f.removed, [old]);
});

test('status shares roster polling; alarm detects lost members without a webhook and keeps the remaining bank', async () => {
  const f = fixture();
  await activate(f);
  const lists = f.lists();
  const wakeAt = f.wakeAt();
  f.advance(500);
  await f.session.request('status', a);
  await f.session.request('status', b);
  assert.equal(f.lists(), lists);
  assert.equal(f.wakeAt(), wakeAt);
  f.advance(4_000);
  f.setMembers([member('b')]);
  await f.make().alarm();
  const status = await f.session.request('status', b);
  assert.equal(status.phase, 'lobby');
  assert.equal(status.remainingMs, BUDGET_MS - 4_500);
  assert.equal(status.joined, true);
  assert.equal((await f.session.request('status', a)).joined, false);
});

test('third seat can join; an unreverified seat is kicked while the other two continue sharing one timer', async () => {
  const f = fixture();
  await activate(f);
  await f.session.request('join', c);
  f.setMembers([member('a'), member('b'), member('c')]);
  await f.session.alarm();
  assert.deepEqual(f.audio, ['a', 'b', 'c']);
  f.advance(60_000);
  await f.session.request('status', b);
  await f.session.request('status', c);
  f.advance(15_000);
  await f.session.alarm();
  assert.deepEqual(f.kicks, ['a']);
  assert.equal((await f.session.request('status', a)).joined, false);
  const status = await f.session.request('status', b);
  assert.equal(status.phase, 'active');
  assert.equal(status.remainingMs, BUDGET_MS - 75_000);
});

test('budget exhausts on alarm, persists across generations, and deletion is retried before a new room', async () => {
  const f = fixture();
  await activate(f);
  f.advance(50_000);
  f.rejectDelete(true);
  await f.session.request('leave', b);
  assert.equal((await f.session.request('join', c)).room, undefined);
  assert.equal(f.created.length, 1);
  f.rejectDelete(false);
  await f.make().alarm();
  const next = await f.session.request('join', c);
  assert.equal(next.remainingMs, 250_000);
  f.setMembers([member('a'), member('c')]);
  await f.session.alarm();
  // Valid status calls maintain seat leases; the budget itself is never renewed by browser activity.
  for (let i = 0; i < 4; i++) {
    f.advance(60_000);
    await f.session.request('status', a);
    await f.session.request('status', c);
  }
  assert.equal(f.wakeAt(), f.now() + 2_000);
  f.advance(10_000);
  await f.make().alarm();
  const ended = await f.make().request('join', b);
  assert.equal(ended.phase, 'ended');
  assert.equal(ended.remainingMs, 0);
  assert.equal(ended.room, undefined);
  assert.equal(f.wakeAt(), undefined);
  assert.equal(f.created.length, 2);
  assert.deepEqual(f.removed, f.created);
});

test('provider uncertainty fails closed without spending past the last verified roster', async () => {
  const f = fixture();
  await activate(f);
  f.advance(10_000);
  await f.session.alarm();
  f.advance(2_000);
  f.rejectList();
  await f.session.alarm();
  const status = await f.session.request('status', a);
  assert.equal(status.room, undefined);
  assert.equal(status.remainingMs, BUDGET_MS - 10_000);
  assert.deepEqual(f.removed, f.created);
});

test('paid voice pauses and resumes across room generations and exhausts after 15 active minutes', async () => {
  const f = fixture(paid);
  await activate(f);
  f.advance(30_000);
  const lobby = await f.session.request('leave', b);
  assert.equal(lobby.totalMs, 900_000);
  assert.equal(lobby.remainingMs, 870_000);
  f.advance(10_000);
  assert.equal((await f.make().request('status', a)).remainingMs, 870_000);
  await f.make().request('join', c);
  f.setMembers([member('a'), member('c')]);
  await f.make().alarm();
  for (let i = 0; i < 14; i++) {
    f.advance(60_000);
    await f.make().request('status', a);
    await f.make().request('status', c);
  }
  assert.equal((await f.make().request('status', a)).remainingMs, 30_000);
  f.advance(30_000);
  await f.make().alarm();
  const ended = await f.make().request('join', b);
  assert.equal(ended.phase, 'ended');
  assert.equal(ended.endedReason, 'budget');
  assert.equal(ended.remainingMs, 0);
  assert.equal(ended.room, undefined);
  assert.deepEqual(f.removed, f.created);
});

test('the application and provider enforce six paid seats and keep twelve free seats', async () => {
  for (const limits of [paid, free]) {
    const f = fixture(limits);
    for (let i = 0; i < limits.seats; i++) assert.equal((await f.session.request('join', actor(`${i}`))).joined, true);
    await assert.rejects(f.session.request('join', actor('overflow')), Conflict);
    assert.deepEqual(f.maxParticipants, [limits.seats]);
  }
});

test('paid meetings cannot repeat bootstrap indefinitely; the last generation can still start audio', async () => {
  const f = fixture(paid);
  for (let i = 0; i < PAID_ROOM_GENERATION_LIMIT; i++) {
    const s = f.make();
    await s.request('join', a);
    const connecting = await s.request('join', b);
    assert.equal(connecting.phase, 'connecting');
    assert.equal(connecting.remainingMs, 900_000);
    if (i === PAID_ROOM_GENERATION_LIMIT - 1) {
      f.setMembers([member('a'), member('b')]);
      await f.make().alarm();
      assert.equal((await f.make().request('status', a)).phase, 'active');
      f.advance(1_000);
      await s.request('leave', b);
    } else {
      f.advance(BOOTSTRAP_MS);
      await f.make().alarm();
    }
  }
  for (const who of [a, b]) {
    const ended = await f.make().request('join', who);
    assert.equal(ended.phase, 'ended');
    assert.equal(ended.endedReason, 'room-limit');
    assert.equal(ended.remainingMs, 0);
    assert.equal(ended.totalMs, 900_000);
    assert.equal(ended.joined, false);
    assert.equal(ended.room, undefined);
  }
  assert.equal(f.state()!.bank, 899_000); // A reconnect cap is distinct from spending the active-time bank.
  assert.equal(f.created.length, PAID_ROOM_GENERATION_LIMIT);
  assert.deepEqual(f.removed, f.created);
});

test('trusted limits are validated and immutable across reloads; missing or mismatched limits cannot initialize or mutate', async () => {
  assert.deepEqual(voiceLimits(5, 12), free);
  assert.deepEqual(voiceLimits(15, 6), paid);
  for (const proof of [{ minutes: 15, seats: 12 }, { minutes: '15', seats: 6 }, null]) {
    const f = fixture();
    await assert.rejects(f.make(proof as VoiceLimits).request('join', a), /invalid verified voice limits/);
    assert.equal(f.state(), undefined);
  }
  const f = fixture(paid);
  await activate(f);
  const original = f.state();
  await assert.rejects(f.make(free).request('leave', a), /Verified voice limits changed/);
  assert.deepEqual(f.state(), original);
  assert.deepEqual(f.removed, []);
});

test('legacy storage retains its free bank and generation and cannot be upgraded in place', async () => {
  const legacy: State = { bank: 123_000, intents: [], room: null, removing: null, lastGeneration: 'legacy' };
  const f = fixture(free, legacy);
  await assert.rejects(f.make(paid).request('join', a), /Verified voice limits changed/);
  assert.deepEqual(f.state(), legacy);
  const status = await f.make().request('status', a);
  assert.equal(status.totalMs, 300_000);
  assert.equal(status.remainingMs, 123_000);
  assert.equal(status.generation, 'legacy');
  assert.deepEqual(f.state()!.limits, free);
  assert.deepEqual(f.created, []);
});

test('incomplete persisted paid state is not treated as a fresh session or as legacy free state', async () => {
  const incomplete: State = { bank: 123_000, intents: [], room: null, removing: null, lastGeneration: 'prior', limits: paid };
  const f = fixture(paid, incomplete);
  await assert.rejects(f.make().request('join', a), /Invalid persisted voice limits/);
  await assert.rejects(f.make().request('join', b), /Invalid persisted voice limits/);
  assert.deepEqual(f.state(), incomplete);
  assert.deepEqual(f.created, []);
});

test('free rooms retain their existing reopen behavior after six abandoned bootstraps', async () => {
  const f = fixture();
  for (let i = 0; i <= PAID_ROOM_GENERATION_LIMIT; i++) {
    await f.make().request('join', a);
    const status = await f.make().request('join', b);
    assert.equal(status.phase, 'connecting');
    assert.equal(status.remainingMs, BUDGET_MS);
    assert.equal(status.endedReason, undefined);
    f.advance(BOOTSTRAP_MS);
    await f.make().alarm();
  }
  assert.equal(f.created.length, PAID_ROOM_GENERATION_LIMIT + 1);
});
