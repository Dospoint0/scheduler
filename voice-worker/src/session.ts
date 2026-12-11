export const BUDGET_MS = 300_000;
export const BOOTSTRAP_MS = 20_000;
export const MAX_MEMBERS = 12;
const LOBBY_LEASE_MS = 20_000;
const ACTIVE_LEASE_MS = 75_000; // Tolerate background browser timer throttling, but require seat re-verification.
const RECONCILE_MS = 2_000;
const RETRY_MS = 1_000;
// A paid meeting can use up to two minutes of pre-audio bootstrap grace in total.
export const PAID_ROOM_GENERATION_LIMIT = 6;

export type VoiceLimits = { readonly minutes: 5; readonly seats: 12 } | { readonly minutes: 15; readonly seats: 6 };
const FREE_LIMITS = { minutes: 5, seats: MAX_MEMBERS } as const;
export function voiceLimits(minutes: unknown, seats: unknown): VoiceLimits | undefined {
  if (minutes === 5 && seats === MAX_MEMBERS) return { ...FREE_LIMITS };
  if (minutes === 15 && seats === 6) return { minutes, seats };
}

export type Action = 'join' | 'status' | 'leave';
export interface Actor { identity: string; connectionId: string; intentId: string }
interface Intent extends Actor { expiresAt: number }
export interface Member { identity: string; sid: string; active: boolean }
export interface Hook { room: string; event: string; identity?: string; sid?: string; atMs?: number }
export interface Provider {
  create(room: string, maxParticipants: number): Promise<void>;
  remove(room: string): Promise<void>;
  kick(room: string, identity: string): Promise<void>;
  members(room: string): Promise<Member[]>; // Empty if the room no longer exists.
  enableAudio(room: string, identity: string): Promise<void>;
  credentials(room: string, identity: string): Promise<{ url: string; token: string }>;
}
interface Room {
  name: string;
  generation: string;
  bootstrapUntil: number;
  created: boolean;
  activeSince: number | null;
  lastConfirmedAt: number | null;
  lastCheckedAt: number | null;
  activeMembers: Record<string, string>;
  audioEnabled: Record<string, string>;
}
export interface State {
  bank: number;
  intents: Intent[];
  room: Room | null;
  removing: string | null;
  lastGeneration: string | null;
  // Missing only on the pre-entitlements storage format (always free).
  limits?: VoiceLimits;
  roomGenerations?: number;
}
type ConfiguredState = State & { limits: VoiceLimits; roomGenerations: number };
export interface SessionStore {
  load(): Promise<State | undefined>;
  save(state: State, wakeAt?: number): Promise<void>;
}
export class Conflict extends Error {}
function matches(intent: Intent, actor: Actor): boolean {
  return intent.identity === actor.identity && intent.connectionId === actor.connectionId && intent.intentId === actor.intentId;
}

// Callers serialize operations from load through all external effects.
export class Session {
  constructor(private store: SessionStore, private provider: Provider, private route: string,
    private now = Date.now, private uuid = () => crypto.randomUUID()) {}

  private async load(): Promise<ConfiguredState | undefined> {
    const state = await this.store.load();
    if (!state) return;
    // Never upgrade a legacy session in place, reset its bank, or change its generation.
    if (state.limits === undefined && state.roomGenerations === undefined) {
      return { ...state, limits: FREE_LIMITS, roomGenerations: 0 };
    }
    const limits = voiceLimits(state.limits?.minutes, state.limits?.seats);
    const count = state.roomGenerations;
    if (!limits || count === undefined || !Number.isInteger(count) || count < 0 ||
        (limits.minutes === 5 ? count !== 0 : count > PAID_ROOM_GENERATION_LIMIT || (state.lastGeneration !== null && count === 0))) {
      throw new Error('Invalid persisted voice limits');
    }
    return { ...state, limits, roomGenerations: count };
  }

  private roomLimitSpent(s: ConfiguredState) {
    return s.limits.minutes === 15 && s.roomGenerations >= PAID_ROOM_GENERATION_LIMIT;
  }

  private save(s: ConfiguredState) {
    const now = this.now();
    const room = s.room;
    const roomDeadline = !room ? Infinity : room.activeSince === null ? room.bootstrapUntil : room.activeSince + s.bank;
    const expires = Math.min(roomDeadline, ...s.intents.map(i => i.expiresAt));
    const poll = s.removing || (room && !room.created) ? now + RETRY_MS
      : room ? (room.lastCheckedAt ?? now) + RECONCILE_MS : Infinity;
    const wake = Math.min(expires, poll);
    return this.store.save(s, Number.isFinite(wake) ? Math.max(now, wake) : undefined);
  }

  private async close(s: ConfiguredState, keep: string[] = [], at = this.now()) {
    if (!s.room) return;
    if (s.room.activeSince !== null) s.bank = Math.max(0, s.bank - Math.max(0, at - s.room.activeSince));
    s.removing = s.room.name;
    s.room = null;
    s.intents = s.bank === 0 || this.roomLimitSpent(s) ? [] : s.intents.filter(i => keep.includes(i.identity))
      .map(i => ({ ...i, expiresAt: this.now() + LOBBY_LEASE_MS }));
    await this.save(s); // Persist the debit and reject credentials before touching the provider.
    await this.cleanup(s);
  }

  private async cleanup(s: ConfiguredState) {
    if (!s.removing) return;
    try { await this.provider.remove(s.removing); } catch { return; } // Alarm retries; no overlapping generation.
    s.removing = null;
    await this.save(s);
  }

  private async maintain(s: ConfiguredState, hook?: Hook, force = false) {
    if (s.removing) await this.cleanup(s);
    const r = s.room;
    if (!r) {
      const filtered = s.intents.filter(i => i.expiresAt > this.now());
      if (filtered.length !== s.intents.length) { s.intents = filtered; await this.save(s); }
      return;
    }
    const now = this.now();
    const currentHook = hook?.room === r.name ? hook : undefined;
    if (currentHook?.event === 'room_finished') {
      await this.close(s, [], Math.min(now, currentHook.atMs ?? now));
      return;
    }
    if (currentHook?.event === 'participant_left' && currentHook.identity && currentHook.sid &&
        r.activeMembers[currentHook.identity] === currentHook.sid) {
      const id = currentHook.identity;
      delete r.activeMembers[id];
      delete r.audioEnabled[id];
      s.intents = s.intents.filter(i => i.identity !== id);
      const keep = Object.keys(r.activeMembers);
      if (r.activeSince !== null && keep.length < 2) {
        await this.close(s, keep, Math.min(now, currentHook.atMs ?? now));
        return;
      }
      await this.save(s);
    }
    if ((r.activeSince !== null && now >= r.activeSince + s.bank) ||
      (r.activeSince === null && now >= r.bootstrapUntil)) {
      await this.close(s);
      return;
    }
    const leaseExpired = s.intents.some(i => i.expiresAt <= now);
    if (r.created && !force && !currentHook && !leaseExpired && r.lastCheckedAt !== null && now < r.lastCheckedAt + RECONCILE_MS) return;
    r.lastCheckedAt = now;
    await this.save(s); // Wake even if a provider request throws or this isolate is interrupted.
    if (!r.created) {
      try { await this.provider.create(r.name, s.limits.seats); } catch { return; }
      r.created = true;
      await this.save(s);
    }
    let members: Member[];
    try { members = await this.provider.members(r.name); } catch {
      // Do not assume a provider outage means audio can keep running or spend unverified time.
      if (r.activeSince !== null) await this.close(s, [], r.lastConfirmedAt ?? r.activeSince);
      return;
    }
    const observed = this.now();
    if ((r.activeSince !== null && observed >= r.activeSince + s.bank) ||
      (r.activeSince === null && observed >= r.bootstrapUntil)) { await this.close(s); return; }
    const allowed = new Set(s.intents.filter(i => i.expiresAt > observed).map(i => i.identity));
    const active = new Map(members.filter(m => allowed.has(m.identity) && m.active && m.sid).map(m => [m.identity, m.sid]));
    if (r.activeSince !== null && active.size < 2) {
      await this.close(s, [...active.keys()], observed);
      return;
    }
    if (r.activeSince === null && active.size >= 2) r.activeSince = observed;
    if (active.size >= 2) r.lastConfirmedAt = observed;
    // An old SID leaving must not remove a replacement participant of the same identity.
    const departed = Object.keys(r.activeMembers).filter(id => !active.has(id) && !members.some(m => m.identity === id));
    s.intents = s.intents.filter(i => !departed.includes(i.identity) && i.expiresAt > observed);
    if (r.activeSince !== null) {
      for (const i of s.intents) if (active.has(i.identity) && r.audioEnabled[i.identity] !== active.get(i.identity)) {
        i.expiresAt = observed + ACTIVE_LEASE_MS;
      }
    }
    r.activeMembers = Object.fromEntries(active);
    await this.save(s);
    const authorized = new Set(s.intents.map(i => i.identity));
    const outsiders = members.filter(m => !authorized.has(m.identity));
    const toEnable = r.activeSince === null ? [] : [...active].filter(([id, sid]) => r.audioEnabled[id] !== sid);
    try {
      await Promise.allSettled([
        ...outsiders.map(m => this.provider.kick(r.name, m.identity)),
        ...toEnable.map(async ([id, sid]) => { await this.provider.enableAudio(r.name, id); r.audioEnabled[id] = sid; }),
      ]).then(results => { if (results.some(result => result.status === 'rejected')) throw new Error('LiveKit update failed'); });
    } catch {
      // If a media permission change has ambiguous outcome, fail closed rather than leave a partly-enabled room.
      await this.close(s);
      return;
    }
    if (toEnable.length) await this.save(s);
    if (r.activeSince !== null && this.now() >= r.activeSince + s.bank) await this.close(s);
  }

  async alarm() {
    const s = await this.load();
    if (s) await this.maintain(s, undefined, true);
  }
  async webhook(hook: Hook) {
    const s = await this.load();
    if (s?.room?.name === hook.room) await this.maintain(s, hook);
  }

  async request(action: Action, actor: Actor, verified: VoiceLimits) {
    const limits = voiceLimits(verified?.minutes, verified?.seats);
    if (!limits) throw new Error('Missing or invalid verified voice limits');
    const totalMs = limits.minutes * 60_000;
    const s = await this.load() ?? { limits, roomGenerations: 0, bank: totalMs, intents: [], room: null, removing: null, lastGeneration: null };
    if (s.limits.minutes !== limits.minutes || s.limits.seats !== limits.seats) throw new Error('Verified voice limits changed');
    const oldGeneration = s.room?.generation;
    let intent = s.intents.find(i => matches(i, actor));
    if (intent && action !== 'leave' && intent.expiresAt > this.now()) {
      intent.expiresAt = this.now() + (s.room?.activeMembers[actor.identity] && s.room.activeSince !== null
        ? ACTIVE_LEASE_MS : LOBBY_LEASE_MS);
    }
    if (action === 'leave' && intent) {
      s.intents = s.intents.filter(i => i !== intent);
      if (s.room) {
        const keep = Object.keys(s.room.activeMembers).filter(id => id !== actor.identity);
        if (s.room.activeSince !== null && keep.length < 2) await this.close(s, keep);
        else if (s.room.activeSince === null && s.intents.length < 2) await this.close(s, s.intents.map(i => i.identity));
      }
      await this.save(s);
    }
    await this.maintain(s, undefined, action === 'leave' && !!intent);
    const now = this.now();
    intent = s.intents.find(i => matches(i, actor));
    if (action === 'join' && s.bank > 0 && (s.room || (oldGeneration == null && !this.roomLimitSpent(s)))) {
      if (!intent) {
        if (s.intents.length >= s.limits.seats || s.intents.some(i => i.identity === actor.identity)) throw new Conflict('Voice seat is already in use');
        intent = { ...actor, expiresAt: now + LOBBY_LEASE_MS };
        s.intents.push(intent);
      }
      if (!s.room && !s.removing && s.intents.length >= 2) {
        const generation = this.uuid();
        if (s.limits.minutes === 15) s.roomGenerations++;
        s.lastGeneration = generation;
        s.room = { name: `voice.${this.route}.${generation}`, generation, bootstrapUntil: now + BOOTSTRAP_MS,
          created: false, activeSince: null, lastConfirmedAt: null, lastCheckedAt: null, activeMembers: {}, audioEnabled: {} };
        await this.save(s);
        await this.maintain(s);
      }
    }
    intent = s.intents.find(i => matches(i, actor));
    await this.save(s);
    const r = s.room;
    const serverNowMs = this.now();
    const activeSinceMs = r?.activeSince ?? null;
    const bankRemainingMs = activeSinceMs === null ? s.bank : Math.max(0, s.bank - (serverNowMs - activeSinceMs));
    const endedReason = bankRemainingMs === 0 ? 'budget' : !r && this.roomLimitSpent(s) ? 'room-limit' : undefined;
    const remainingMs = endedReason ? 0 : bankRemainingMs;
    const phase = endedReason ? 'ended' : activeSinceMs !== null ? 'active'
      : r ? 'connecting' : s.intents.length ? 'lobby' : 'idle';
    const room = remainingMs > 0 && r?.created && intent ? await this.provider.credentials(r.name, actor.identity) : undefined;
    return { phase, endedReason, totalMs, remainingMs, activeSinceMs, serverNowMs, generation: r?.generation ?? s.lastGeneration, joined: !!intent, room };
  }
}
