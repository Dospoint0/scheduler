import { SenderError, table, t, type InferSchema, type ReducerCtx, type schema } from 'spacetimedb/server';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const JOB_TTL = 20 * HOUR; // Stay within Resend's 24h idempotency window.
const REPORT_TTL = 7 * DAY;
const GLOBAL_REQUESTS_PER_DAY = 35;
const CLAIMS_PER_DAY = 90; // Includes retries; leave headroom on Resend Free.
const MAX_VOTES = 4_000;
const MAX_ATTEMPTS = 5;
const BATCH_SIZE = 2;
const VERIFICATION = 'verification';
const SUMMARY = 'summary';

export const reportDeliveryService = table({ name: 'report_delivery_service' }, {
  id: t.u8().primaryKey(), identity: t.identity(),
});
export const emailReport = table({ name: 'email_report', indexes: [
  { accessor: 'by_event', algorithm: 'btree', columns: ['eventId'] },
]}, {
  id: t.u64().primaryKey().autoInc(), eventId: t.string(), eventCreatedAt: t.timestamp(),
  recipient: t.string(), offsetMinutes: t.i16(), confirmed: t.bool(),
  expiresAtMs: t.u64(), snapshot: t.string(),
});
export const emailReportJob = table({ name: 'email_report_job' }, {
  id: t.string().primaryKey(), reportId: t.u64(), kind: t.string(), availableAtMs: t.u64(),
  expiresAtMs: t.u64(), attempts: t.u8(),
});
export const emailReportRate = table({ name: 'email_report_rate' }, {
  key: t.string().primaryKey(), day: t.u64(), count: t.u8(),
});

export const reportTables = { reportDeliveryService, emailReport, emailReportJob, emailReportRate };
// The module combines these tables with its own event and availability schema.
type ReportSchema = ReturnType<typeof schema<typeof reportTables>>;
type Context = Pick<ReducerCtx<InferSchema<ReportSchema>>, 'db' | 'sender' | 'timestamp'>;
const now = (ctx: Context) => ctx.timestamp.microsSinceUnixEpoch / 1000n;
const utcDay = (ms: bigint) => ms / BigInt(DAY);
const jobId = (id: bigint, kind: string) => `${id}:${kind}`;

export function reportConfigured(ctx: Context): boolean {
  return !!ctx.db.reportDeliveryService.id.find(1);
}

function isService(ctx: Context): boolean {
  return ctx.db.reportDeliveryService.id.find(1)?.identity.toHexString() === ctx.sender.toHexString();
}

function take(ctx: Context, key: string, day: bigint, limit: number) {
  const row = ctx.db.emailReportRate.key.find(key);
  const count = row?.day === day ? row.count : 0;
  if (count >= limit) return false;
  const next = { key, day, count: count + 1 };
  if (row) ctx.db.emailReportRate.key.update(next);
  else ctx.db.emailReportRate.insert(next);
  return true;
}

function queue(ctx: Context, reportId: bigint, kind: string, ms: bigint, expiresAtMs: bigint) {
  if (expiresAtMs <= ms) return;
  ctx.db.emailReportJob.insert({ id: jobId(reportId, kind), reportId, kind, availableAtMs: ms, expiresAtMs, attempts: 0 });
}

function deleteReport(ctx: Context, id: bigint) {
  ctx.db.emailReportJob.id.delete(jobId(id, VERIFICATION));
  ctx.db.emailReportJob.id.delete(jobId(id, SUMMARY));
  ctx.db.emailReport.id.delete(id);
}

function parseAddress(input: string) {
  const address = input.trim();
  // One ASCII mailbox only: no provider headers, display names or recipient lists.
  if (address.length > 254 || !/^[a-z0-9!#$%&'*+\-/=?^_`{|}~.]{1,64}@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(address)) return;
  const [local, ...domain] = address.split('@');
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return;
  return `${local}@${domain.join('@').toLowerCase()}`;
}

export function requestEmailReport(ctx: Context, eventId: string, input: string, offsetMinutes: number) {
  if (!reportConfigured(ctx)) throw new SenderError('Email summaries are not configured.');
  const recipient = parseAddress(input);
  if (!recipient) throw new SenderError('Enter a valid email address for the summary.');
  if (!Number.isInteger(offsetMinutes) || Math.abs(offsetMinutes) > 14 * 60) throw new SenderError('Invalid email time zone.');
  const ms = now(ctx);
  const day = utcDay(ms);
  if (!take(ctx, 'global:request', day, GLOBAL_REQUESTS_PER_DAY) ||
      !take(ctx, `identity:${ctx.sender.toHexString()}`, day, 2) ||
      !take(ctx, `recipient:${recipient.toLowerCase()}`, day, 1)) {
    throw new SenderError('Email summary limit reached. You can still create the event without an email.');
  }
  const expiresAtMs = ms + BigInt(JOB_TTL);
  const report = ctx.db.emailReport.insert({ id: 0n, eventId, eventCreatedAt: ctx.timestamp,
    recipient, offsetMinutes, confirmed: false, expiresAtMs, snapshot: '' });
  queue(ctx, report.id, VERIFICATION, ms, expiresAtMs);
}

type Event = { id: string; createdAt: { microsSinceUnixEpoch: bigint };
  days: readonly number[] | Uint8Array; durationMinutes: number };
type Availability = { identity: { toHexString(): string }; dayIndex: number; startMinute: number;
  durationMinutes: number; offsetMinutes: number };

/** Called by the ordinary event sweep before any availability is deleted. */
export function snapshotEmailReport(ctx: Context, event: Event, availability: Iterable<Availability>) {
  const ms = now(ctx);
  for (const report of ctx.db.emailReport.by_event.filter(event.id)) {
    if (report.eventCreatedAt.microsSinceUnixEpoch !== event.createdAt.microsSinceUnixEpoch) continue;
    if (report.expiresAtMs <= ms) { deleteReport(ctx, report.id); continue; }
    const votes = [];
    let truncated = false;
    for (const row of availability) {
      if (votes.length >= MAX_VOTES) { truncated = true; break; }
      votes.push({ voterId: row.identity.toHexString(), dayIndex: row.dayIndex, startMinute: row.startMinute,
        durationMinutes: row.durationMinutes, offsetMinutes: row.offsetMinutes });
    }
    const snapshot = JSON.stringify({ organizerOffsetMinutes: report.offsetMinutes,
      slotDurationMinutes: event.durationMinutes, days: [...event.days], votes, truncated });
    const deadline = report.confirmed ? ms + BigInt(JOB_TTL) : report.expiresAtMs;
    ctx.db.emailReport.id.update({ ...report, expiresAtMs: deadline, snapshot });
    if (report.confirmed) queue(ctx, report.id, SUMMARY, ms, deadline);
  }
}

export function confirmReport(ctx: Context, reportId: string): boolean {
  if (!isService(ctx) || !/^[1-9][0-9]{0,19}$/.test(reportId)) return false;
  const id = BigInt(reportId);
  if (id > 0xffff_ffff_ffff_ffffn) return false;
  const report = ctx.db.emailReport.id.find(id);
  const ms = now(ctx);
  if (!report || report.expiresAtMs <= ms) return false;
  if (report.confirmed) return true;
  ctx.db.emailReportJob.id.delete(jobId(id, VERIFICATION));
  const deadline = ms + BigInt(report.snapshot ? JOB_TTL : REPORT_TTL);
  ctx.db.emailReport.id.update({ ...report, confirmed: true, expiresAtMs: deadline });
  if (report.snapshot) queue(ctx, id, SUMMARY, ms, deadline);
  return true;
}

export function claimReports(ctx: Context): string[] {
  if (!isService(ctx)) return [];
  const ms = now(ctx);
  const work: string[] = [];
  for (const job of ctx.db.emailReportJob.iter()) {
    if (job.availableAtMs > ms || job.expiresAtMs <= ms || job.attempts >= MAX_ATTEMPTS) continue;
    const report = ctx.db.emailReport.id.find(job.reportId);
    if (!report || report.expiresAtMs <= ms || (job.kind === SUMMARY && (!report.confirmed || !report.snapshot))) continue;
    if (!take(ctx, 'global:claim', utcDay(ms), CLAIMS_PER_DAY)) break;
    const leaseId = String(job.attempts + 1);
    ctx.db.emailReportJob.id.update({ ...job, attempts: job.attempts + 1, availableAtMs: ms + BigInt(10 * 60_000) });
    work.push(JSON.stringify({ jobId: job.id, leaseId, recipient: report.recipient, reportId: String(report.id),
      expiresAtMs: Number(job.expiresAtMs), kind: job.kind, ...(job.kind === SUMMARY ? { snapshot: JSON.parse(report.snapshot) } : {}) }));
    if (work.length === BATCH_SIZE) break;
  }
  return work;
}

export function finishReport(ctx: Context, id: string, leaseId: string, outcome: string): boolean {
  if (!isService(ctx) || !/^\d{1,20}:(verification|summary)$/.test(id) || !/^[1-5]$/.test(leaseId) ||
      !['sent', 'retry', 'drop'].includes(outcome)) return false;
  const job = ctx.db.emailReportJob.id.find(id);
  if (!job || String(job.attempts) !== leaseId) return false;
  if (outcome === 'retry' && job.attempts < MAX_ATTEMPTS) return true; // Retry after current lease expires.
  if (job.kind === SUMMARY || outcome !== 'sent') deleteReport(ctx, job.reportId);
  else ctx.db.emailReportJob.id.delete(id);
  return true;
}

export function sweepEmailReports(ctx: Context) {
  const ms = now(ctx);
  for (const row of ctx.db.emailReport.iter()) if (row.expiresAtMs <= ms) deleteReport(ctx, row.id);
  const day = utcDay(ms);
  for (const row of ctx.db.emailReportRate.iter()) if (row.day + 1n < day) ctx.db.emailReportRate.key.delete(row.key);
}
