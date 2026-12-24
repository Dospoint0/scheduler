import { handleBug, type BugEnv } from './bugs';
import { DurableObject } from 'cloudflare:workers';
import { handleMailConfirmation, MAIL_CONFIRM_PATH, runMailCron, type MailEnv } from './mail';
import { livekit, webhookReceiver, type LiveKitEnv } from './livekit';
import { Conflict, Session, voiceLimits, type Action, type Actor, type Hook, type State, type VoiceLimits } from './session';

interface Env extends LiveKitEnv, MailEnv, BugEnv {
  VOICE_SESSIONS: DurableObjectNamespace;
  STDB_HTTP_URL: string;
  STDB_DATABASE: string;
  VOICE_ALLOWED_ORIGIN: string;
}
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const intentPattern = new RegExp(`^${uuid}$`);
const roomPattern = new RegExp(`^voice\\.([0-9a-f]{64})\\.${uuid}$`);
const cache = { 'Cache-Control': 'no-store' };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: cache });
const error = (status: number, message: string) => json({ error: message }, status);
class Unavailable extends Error {
  constructor(readonly area: string, readonly status?: number) { super(area); }
}
function diagnose(area: string, e: unknown) {
  // No error messages, URLs, request data, provider bodies, or credentials.
  const kind = e instanceof TypeError ? 'TypeError' : e instanceof DOMException ? 'DOMException' : 'Error';
  console.warn('voice worker unavailable', e instanceof Unavailable ? e.area : area, e instanceof Unavailable ? e.status : kind);
}

export class VoiceSession extends DurableObject<Env> {
  private queue: Promise<unknown> = Promise.resolve();
  private session(route = '') {
    const storage = this.ctx.storage;
    return new Session({
      load: () => storage.get<State>('session'),
      save: (state, wakeAt) => storage.transaction(async txn => {
        await txn.put('session', state);
        if (wakeAt !== undefined) await txn.setAlarm(wakeAt);
        else await txn.deleteAlarm();
      }),
    }, livekit(this.env), route);
  }
  private serial<T>(run: () => Promise<T>): Promise<T> {
    const pending = this.queue.then(run);
    this.queue = pending.catch(() => {});
    return pending;
  }
  async fetch(request: Request): Promise<Response> {
    return this.serial(async () => {
      const path = new URL(request.url).pathname;
      if (path === '/hook') {
        await this.session().webhook(await request.json<Hook>());
        return new Response(null, { status: 204 });
      }
      if (path !== '/session') return error(404, 'Not found');
      const { action, actor, route, limits } = await request.json<{ action: Action; actor: Actor; route: string; limits: VoiceLimits }>();
      try { return json(await this.session(route).request(action, actor, limits)); }
      catch (e) {
        if (e instanceof Conflict) return error(409, e.message);
        diagnose('durable-session', e);
        return error(503, 'Voice session unavailable');
      }
    });
  }
  async alarm() { await this.serial(() => this.session().alarm()); }
}

type SeatInput = { eventId: string; connectionId: string; intentId: string; action: Action };
function parseSeatInput(body: unknown): SeatInput | undefined {
  if (!body || typeof body !== 'object') return;
  const b = body as Partial<SeatInput>;
  if (typeof b.eventId !== 'string' || !b.eventId || b.eventId.length > 128 ||
      typeof b.connectionId !== 'string' || !/^[a-f0-9]{32}$/.test(b.connectionId) ||
      typeof b.intentId !== 'string' || !intentPattern.test(b.intentId) ||
      (b.action !== 'join' && b.action !== 'status' && b.action !== 'leave')) return;
  return { eventId: b.eventId, connectionId: b.connectionId, intentId: b.intentId, action: b.action };
}

async function verifySeat(env: Env, input: SeatInput, authorization: string) {
  let url: URL;
  try { url = new URL(`/v1/database/${encodeURIComponent(env.STDB_DATABASE)}/call/verify_voice_seat_with_entitlements`, env.STDB_HTTP_URL); }
  catch { throw new Unavailable('seat-config'); }
  if (url.protocol !== 'https:') throw new Unavailable('seat-config');
  let result: Response;
  try {
    result = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4000),
      headers: { 'Content-Type': 'application/json', Authorization: authorization },
      body: JSON.stringify([input.eventId, input.connectionId]),
    });
  } catch (e) {
    diagnose('seat-fetch', e);
    throw new Unavailable('seat-fetch');
  }
  if (result.status === 401 || result.status === 403) return;
  if (!result.ok) throw new Unavailable('seat-http-status', result.status);
  let proof: unknown;
  try { proof = await result.json(); } catch { throw new Unavailable('seat-json'); }
  if (!Array.isArray(proof) || proof.length !== 4) throw new Unavailable('seat-shape');
  const [identity, eventCreatedAt, minutes, seats] = proof;
  if (identity === '' && eventCreatedAt === '' && minutes === 0 && seats === 0) return;
  const limits = voiceLimits(minutes, seats);
  if (typeof identity !== 'string' || !/^[a-f0-9]{64}$/.test(identity) ||
      typeof eventCreatedAt !== 'string' || !/^-?\d{1,20}$/.test(eventCreatedAt) || !limits) throw new Unavailable('seat-proof-format');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([input.eventId, eventCreatedAt])));
  const route = Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('');
  return { route, identity, limits };
}

async function session(request: Request, env: Env) {
  const authorization = request.headers.get('Authorization');
  if (!authorization || !/^Bearer [^\s]+$/i.test(authorization)) return error(401, 'Authentication required');
  const text = await request.text();
  if (text.length > 2048) return error(413, 'Request too large');
  let input: SeatInput | undefined;
  try { input = parseSeatInput(JSON.parse(text)); } catch { return error(400, 'Invalid request'); }
  if (!input) return error(400, 'Invalid request');
  const proof = await verifySeat(env, input, authorization);
  if (!proof) return error(403, 'An active meeting seat is required');
  const id = env.VOICE_SESSIONS.idFromName(proof.route);
  return env.VOICE_SESSIONS.get(id).fetch('https://private/session', { method: 'POST',
    body: JSON.stringify({ action: input.action, route: proof.route, limits: proof.limits,
      actor: { identity: proof.identity, connectionId: input.connectionId, intentId: input.intentId } }),
  });
}

async function webhook(request: Request, env: Env) {
  const authorization = request.headers.get('Authorization');
  if (!authorization) return error(401, 'Missing webhook signature');
  const text = await request.text();
  if (text.length > 262144) return error(413, 'Request too large');
  const receiver = webhookReceiver(env);
  if (!receiver) return error(503, 'Webhook verifier unavailable');
  let event;
  try { event = await receiver.receive(text, authorization); }
  catch { return error(401, 'Invalid webhook signature'); }
  const room = event.room?.name;
  const route = room?.match(roomPattern)?.[1];
  if (!route || !['participant_joined', 'participant_left', 'participant_connection_aborted', 'room_finished'].includes(event.event)) {
    return new Response(null, { status: 204 });
  }
  const seconds = Number(event.createdAt);
  const hook: Hook = { room: room!, event: event.event, identity: event.participant?.identity,
    sid: event.participant?.sid, atMs: seconds > 0 && Number.isSafeInteger(seconds) ? seconds * 1000 : undefined };
  const id = env.VOICE_SESSIONS.idFromName(route);
  return env.VOICE_SESSIONS.get(id).fetch('https://private/hook', { method: 'POST', body: JSON.stringify(hook) });
}

export default {
  async scheduled(_event, env) {
    const delivery = await runMailCron(env);
    if (delivery.errors) console.warn('Email report delivery errors', delivery.errors);
  },
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/bugs') return handleBug(request, env);
    if (path === MAIL_CONFIRM_PATH) return handleMailConfirmation(request, env);
    if (path === '/webhooks/livekit') {
      if (request.method !== 'POST') return error(405, 'Method not allowed');
      try { return await webhook(request, env); } catch { return error(503, 'Webhook processing unavailable'); }
    }
    if (path !== '/voice/session') return error(404, 'Not found');
    const origin = request.headers.get('Origin');
    if (!env.VOICE_ALLOWED_ORIGIN || (origin !== null && origin !== env.VOICE_ALLOWED_ORIGIN)) return error(403, 'Origin not allowed');
    const cors = { 'Access-Control-Allow-Origin': env.VOICE_ALLOWED_ORIGIN, Vary: 'Origin' };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: {
      ...cors, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', ...cache,
    } });
    let response: Response;
    try { response = request.method === 'POST' ? await session(request, env) : error(405, 'Method not allowed'); }
    catch (e) { diagnose('public-session', e); response = error(503, 'Voice service unavailable'); }
    const outgoing = new Response(response.body, response);
    for (const [key, value] of Object.entries(cors)) outgoing.headers.set(key, value);
    return outgoing;
  },
} satisfies ExportedHandler<Env>;
