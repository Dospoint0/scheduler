import type { Timestamp } from 'spacetimedb';
import { SenderError, table, t, type InferSchema, type ReducerCtx, type schema } from 'spacetimedb/server';

/**
 * Provision with the database owner's CLI credentials (there is no public admin reducer).
 * Generate a 32-byte random code, then SHA-256 its decoded bytes, not the hex text:
 *   code=$(openssl rand -hex 32)
 *   hash=$(printf '%s' "$code" | xxd -r -p | openssl dgst -sha256 -r | cut -d ' ' -f 1)
 * Deliver $code privately; send only $hash to SQL. Use a stable opaque account ID and
 * a future UTC expiration in integer microseconds since the Unix epoch:
 *   spacetime sql "$DB" "INSERT INTO membership_account (id, code_hash, expires_at_micros, revoked) VALUES ('account-001', '$hash', $expires_at_micros, false)"
 * Revoke using `UPDATE membership_account SET revoked = true WHERE id = 'account-001'`.
 * When reactivating a revoked or expired account, rotate the hash (invalidating all
 * previous sign-ins) and keep its ID so renewal cannot reset this month's quota.
 * On a local published database use `--server local`; `spacetime sql --anonymous`
 * must not be able to read or mutate any membership table. Use synthetic codes locally.
 */
const membershipAccount = table(
  { name: 'membership_account' },
  {
    id: t.string().primaryKey(),
    codeHash: t.string().unique(),
    expiresAtMicros: t.u64(),
    revoked: t.bool(),
  }
);

const membershipSignIn = table(
  { name: 'membership_sign_in' },
  {
    identity: t.identity().primaryKey(),
    accountId: t.string(),
    // The digest must still match after rotation; an old link cannot follow a new code.
    codeHash: t.string(),
  }
);

const membershipVoiceUsage = table(
  { name: 'membership_voice_usage' },
  {
    accountId: t.string().primaryKey(),
    month: t.u32(),
    count: t.u32(),
  }
);

const membershipVoiceGrant = table(
  { name: 'membership_voice_grant' },
  {
    eventId: t.string().primaryKey(),
    voiceMinutes: t.u32(),
    voiceSeats: t.u32(),
  }
);

export const membershipTables = {
  membershipAccount,
  membershipSignIn,
  membershipVoiceUsage,
  membershipVoiceGrant,
};

// Type the helpers against just their own tables, without importing the combined schema.
type MembershipSchema = ReturnType<typeof schema<typeof membershipTables>>;
type MembershipCtx = Pick<ReducerCtx<InferSchema<MembershipSchema>>, 'db' | 'sender' | 'timestamp'>;

const MONTHLY_VOICE_CREDITS = 2;
const FREE_VOICE = { voiceMinutes: 5, voiceSeats: 12 };
const MEMBER_VOICE = { voiceMinutes: 15, voiceSeats: 6 };

function utcMonth(timestamp: Timestamp): number {
  const date = timestamp.toDate();
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

function accountIsActive(account: { revoked: boolean; expiresAtMicros: bigint }, timestamp: Timestamp): boolean {
  return !account.revoked && account.expiresAtMicros > timestamp.microsSinceUnixEpoch;
}

function activeAccountId(ctx: MembershipCtx): string | undefined {
  const signIn = ctx.db.membershipSignIn.identity.find(ctx.sender);
  if (!signIn) return;
  const account = ctx.db.membershipAccount.id.find(signIn.accountId);
  if (account && account.codeHash === signIn.codeHash && accountIsActive(account, ctx.timestamp)) return account.id;
}

export function readMembership(ctx: MembershipCtx) {
  const accountId = activeAccountId(ctx);
  if (accountId === undefined) return { active: false, remainingVoiceCredits: 0 };
  const usage = ctx.db.membershipVoiceUsage.accountId.find(accountId);
  const used = usage?.month === utcMonth(ctx.timestamp) ? usage.count : 0;
  return { active: true, remainingVoiceCredits: Math.max(0, MONTHLY_VOICE_CREDITS - used) };
}

export function attachMembership(ctx: MembershipCtx, code: string): boolean {
  const codeHash = hashMembershipCode(code);
  if (!codeHash) return false;
  const account = ctx.db.membershipAccount.codeHash.find(codeHash);
  if (!account || !accountIsActive(account, ctx.timestamp)) return false;

  const link = { identity: ctx.sender, accountId: account.id, codeHash };
  if (ctx.db.membershipSignIn.identity.find(ctx.sender)) ctx.db.membershipSignIn.identity.update(link);
  else ctx.db.membershipSignIn.insert(link);
  return true;
}

export function detachMembership(ctx: MembershipCtx): void {
  ctx.db.membershipSignIn.identity.delete(ctx.sender);
}

/** Called in the event creation transaction: the credit and event commit together. */
export function reserveMemberVoice(ctx: MembershipCtx, eventId: string): void {
  const accountId = activeAccountId(ctx);
  if (accountId === undefined) throw new SenderError('Sign in with an active membership to use a voice credit.');
  const month = utcMonth(ctx.timestamp);
  const usage = ctx.db.membershipVoiceUsage.accountId.find(accountId);
  const used = usage?.month === month ? usage.count : 0;
  if (used >= MONTHLY_VOICE_CREDITS) throw new SenderError('You have used both membership voice credits for this UTC month.');

  const nextUsage = { accountId, month, count: used + 1 };
  if (usage) ctx.db.membershipVoiceUsage.accountId.update(nextUsage);
  else ctx.db.membershipVoiceUsage.insert(nextUsage);
  ctx.db.membershipVoiceGrant.insert({ eventId, ...MEMBER_VOICE });
}

/** Deleting an event does not refund the credit that created its voice grant. */
export function deleteMemberVoiceGrant(ctx: MembershipCtx, eventId: string): void {
  ctx.db.membershipVoiceGrant.eventId.delete(eventId);
}

export function readVoiceEntitlements(ctx: MembershipCtx, eventId: string) {
  const grant = ctx.db.membershipVoiceGrant.eventId.find(eventId);
  return grant ? { voiceMinutes: grant.voiceMinutes, voiceSeats: grant.voiceSeats } : FREE_VOICE;
}

// FIPS 180-4 SHA-256, specialized to one padded block for a 32-byte input.
// Spacetime's deterministic TS runtime does not expose Node crypto or Web Crypto.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const SHA256_IV = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

function rotr(word: number, bits: number): number {
  return (word >>> bits) | (word << (32 - bits));
}

function hashMembershipCode(input: string): string | undefined {
  // Bound work on untrusted input; hexadecimal case does not change the decoded bytes.
  if (input.length !== 64 || !/^[0-9a-f]{64}$/i.test(input)) return;
  const words = new Uint32Array(64);
  for (let i = 0; i < 8; i++) words[i] = parseInt(input.slice(i * 8, i * 8 + 8), 16);
  words[8] = 0x80000000;
  words[15] = 256;
  for (let i = 16; i < 64; i++) {
    const x = words[i - 15];
    const y = words[i - 2];
    const s0 = rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3);
    const s1 = rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10);
    words[i] = words[i - 16] + s0 + words[i - 7] + s1;
  }

  let [a, b, c, d, e, f, g, h] = SHA256_IV;
  for (let i = 0; i < 64; i++) {
    const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
    const choice = (e & f) ^ (~e & g);
    const temp1 = (h + s1 + choice + SHA256_K[i] + words[i]) >>> 0;
    const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
    const majority = (a & b) ^ (a & c) ^ (b & c);
    const temp2 = (s0 + majority) >>> 0;
    [a, b, c, d, e, f, g, h] = [(temp1 + temp2) >>> 0, a, b, c, (d + temp1) >>> 0, e, f, g];
  }
  return [a, b, c, d, e, f, g, h].map((word, i) => ((word + SHA256_IV[i]) >>> 0).toString(16).padStart(8, '0')).join('');
}
