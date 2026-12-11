import { AccessToken, ParticipantInfo_State, RoomServiceClient, ServerError, TrackSource, WebhookReceiver } from 'livekit-server-sdk';
import type { Provider } from './session';

export interface LiveKitEnv {
  LIVEKIT_URL: string;
  LIVEKIT_API_KEY: string;
  LIVEKIT_API_SECRET: string;
  LIVEKIT_WEBHOOK_API_KEY?: string;
  LIVEKIT_WEBHOOK_API_SECRET?: string;
}
const missing = (e: unknown) => e instanceof ServerError && e.code === 'not_found';

export function livekit(env: LiveKitEnv): Provider {
  const url = new URL(env.LIVEKIT_URL);
  if (url.protocol !== 'wss:' || !env.LIVEKIT_API_KEY || !env.LIVEKIT_API_SECRET) throw new Error('LiveKit staging is not configured');
  url.protocol = 'https:';
  const service = new RoomServiceClient(url.origin, env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET,
    { requestTimeout: 2, failover: false });
  return {
    async create(name, maxParticipants) { await service.createRoom({ name, emptyTimeout: 30, departureTimeout: 3, maxParticipants }); },
    async remove(room) { try { await service.deleteRoom(room); } catch (e) { if (!missing(e)) throw e; } },
    async kick(room, identity) {
      try { await service.removeParticipant(room, identity, { revokeTokenTs: BigInt(Math.floor(Date.now() / 1000) + 1) }); }
      catch (e) { if (!missing(e)) throw e; }
    },
    async members(room) {
      try {
        return (await service.listParticipants(room)).map(p => ({ identity: p.identity, sid: p.sid, active: p.state === ParticipantInfo_State.ACTIVE }));
      } catch (e) { if (missing(e)) return []; throw e; }
    },
    async enableAudio(room, identity) {
      await service.updateParticipant(room, identity, { permission: {
        canPublish: true, canPublishSources: [TrackSource.MICROPHONE], canSubscribe: true,
        canPublishData: false, canUpdateMetadata: false,
      } });
    },
    async credentials(room, identity) {
      const token = new AccessToken(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, { identity, ttl: 20 });
      token.addGrant({ room, roomJoin: true, canPublish: false, canSubscribe: false, canPublishData: false,
        canPublishSources: [TrackSource.MICROPHONE], canUpdateOwnMetadata: false });
      return { url: env.LIVEKIT_URL, token: await token.toJwt() };
    },
  };
}

export function webhookReceiver(env: LiveKitEnv) {
  if (Boolean(env.LIVEKIT_WEBHOOK_API_KEY) !== Boolean(env.LIVEKIT_WEBHOOK_API_SECRET)) return;
  const key = env.LIVEKIT_WEBHOOK_API_KEY ?? env.LIVEKIT_API_KEY;
  const secret = env.LIVEKIT_WEBHOOK_API_SECRET ?? env.LIVEKIT_API_SECRET;
  if (key && secret) return new WebhookReceiver(key, secret);
}
