export interface MailEnv {
  STDB_HTTP_URL?: string;
  STDB_DATABASE?: string;
  STDB_REPORT_TOKEN?: string;
  RESEND_API_KEY?: string;
  REPORT_FROM_EMAIL?: string;
  REPORT_PUBLIC_URL?: string;
  REPORT_LINK_SECRET?: string;
}

export const MAIL_CONFIRM_PATH = '/reports/confirm';
const DAY = 1440;
const WEEK = 7 * DAY;
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const RESEND = 'https://api.resend.com/emails';
const identifier = /^[A-Za-z0-9_-]{1,128}$/;
const jobIdentifier = /^[A-Za-z0-9_:-]{1,128}$/;
const TIMEOUT = 5000;
type Fetch = typeof fetch;
type Outcome = 'sent' | 'retry' | 'drop';
type Mail = { subject: string; text: string; attachments?: { filename: string; content: string }[] };

type Vote = {
  voterId: string;
  dayIndex: number;
  startMinute: number;
  durationMinutes: number;
  offsetMinutes: number;
};
export type ReportSnapshot = {
  organizerOffsetMinutes: number;
  slotDurationMinutes: number;
  days: readonly number[];
  votes: readonly Vote[];
  truncated?: boolean;
};

type Window = { first: number; last: number; voters: number };

/** Find every possible whole-minute slot start in the organiser's repeating week.
 * Merge runs by voter *before* counting so duplicates and adjacent runs cannot
 * inflate the count or lose coverage when a slot crosses local midnight. */
function windows(snapshot: ReportSnapshot): Window[] {
  const byVoter = new Map<string, [number, number][]>();
  for (const vote of snapshot.votes) {
    const start = vote.dayIndex * DAY + vote.startMinute - vote.offsetMinutes + snapshot.organizerOffsetMinutes;
    const ranges = byVoter.get(vote.voterId) ?? [];
    for (const shift of [-WEEK, 0, WEEK, 2 * WEEK]) {
      ranges.push([start + shift, start + shift + vote.durationMinutes]);
    }
    byVoter.set(vote.voterId, ranges);
  }
  const delta = new Int32Array(WEEK + 1);
  for (const ranges of byVoter.values()) {
    ranges.sort(([a], [b]) => a - b);
    const count = (start: number, end: number) => {
      const first = Math.max(0, start);
      const last = Math.min(WEEK - 1, end - snapshot.slotDurationMinutes);
      if (first <= last) {
        delta[first]++;
        delta[last + 1]--;
      }
    };
    let [start, end] = ranges[0];
    for (let i = 1; i < ranges.length; i++) {
      const [a, b] = ranges[i];
      if (a <= end) end = Math.max(end, b);
      else { count(start, end); start = a; end = b; }
    }
    count(start, end);
  }

  const selectedDays = new Set(snapshot.days);
  const results: Window[] = [];
  let voters = 0;
  for (let minute = 0; minute < WEEK; minute++) {
    voters += delta[minute];
    if (!voters || !selectedDays.has(Math.floor(minute / DAY))) continue;
    const prev = results.at(-1);
    if (minute % DAY && prev?.last === minute - 1 && prev.voters === voters) prev.last = minute;
    else results.push({ first: minute, last: minute, voters });
  }
  return results;
}

const pad = (n: number) => String(n).padStart(2, '0');
const clock = (minute: number) => `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
const offset = (minute: number) => `UTC${minute < 0 ? '-' : '+'}${clock(Math.abs(minute))}`;

export function renderSummaryEmail(snapshot: ReportSnapshot): Mail {
  const candidates = windows(snapshot);
  const best = [...candidates].sort((a, b) => b.voters - a.voters || a.first - b.first).slice(0, 5);
  const lines = [
    'Scheduled week (repeats weekly)',
    `Organiser's UTC offset at creation: ${offset(snapshot.organizerOffsetMinutes)}`,
    `Slot duration: ${snapshot.slotDurationMinutes} ${snapshot.slotDurationMinutes === 1 ? 'minute' : 'minutes'}`,
    '',
  ];
  if (best.length) {
    lines.push('Top time windows (possible start times, inclusive):');
    for (const { first, last, voters } of best) {
      const start = clock(first % DAY);
      const span = last === first ? start : `${start}–${clock(last % DAY)}`;
      lines.push(`- ${DAYS[Math.floor(first / DAY)]} ${span}: ${voters} ${voters === 1 ? 'voter' : 'voters'}`);
    }
    lines.push('', 'Best full-slot turnout by day:');
    for (const day of [...new Set(snapshot.days)].sort((a, b) => a - b)) {
      const turnout = candidates.reduce((max, w) => Math.floor(w.first / DAY) === day ? Math.max(max, w.voters) : max, 0);
      lines.push(`- ${DAYS[day]}: ${turnout} ${turnout === 1 ? 'voter' : 'voters'}`);
    }
    lines.push('', 'Counts include each voter once, only if available for the full slot.',
      'The attached CSV lists every start-time range with at least one available voter.');
  } else {
    lines.push('No availability covers a full slot on the scheduled days.');
  }
  if (snapshot.truncated) lines.push('', 'Only part of the availability could be included; counts may be lower than the actual totals.');
  // The CSV contains aggregate counts and fixed-format ASCII values only.
  const csv = [
    'Weekday,First start,Last start (inclusive),Voters available for full slot,UTC offset,Slot minutes',
    ...candidates.map(({ first, last, voters }) => [DAYS[Math.floor(first / DAY)], clock(first % DAY),
      clock(last % DAY), voters, offset(snapshot.organizerOffsetMinutes), snapshot.slotDurationMinutes].join(',')),
  ].join('\r\n');
  return { subject: 'Scheduling summary', text: lines.join('\n'),
    ...(candidates.length ? { attachments: [{ filename: 'weekly-availability.csv', content: btoa(csv) }] } : {}) };
}

export function renderVerificationEmail(url: URL) {
  return {
    subject: 'Confirm scheduling email opt-in',
    text: ['To opt in to a scheduling summary, open this link and select Confirm:', '', url.href, '',
      'If you did not request this, ignore this email.'].join('\n'),
  };
}

function dbConfig(env: MailEnv) {
  const token = env.STDB_REPORT_TOKEN?.trim();
  const db = env.STDB_DATABASE?.trim();
  if (!token || /\s/.test(token) || !db || !env.STDB_HTTP_URL) return;
  try {
    const url = new URL(`/v1/database/${encodeURIComponent(db)}/call/`, env.STDB_HTTP_URL);
    if (url.protocol === 'https:' && !url.username && !url.password) return { url, token };
  } catch { /* Not configured. */ }
}

type DbConfig = NonNullable<ReturnType<typeof dbConfig>>;
function callDb(fetcher: Fetch, db: DbConfig, procedure: string, args: unknown[]) {
  return fetcher(new URL(procedure, db.url), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT),
    headers: { Authorization: `Bearer ${db.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
}

const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const isId = (v: unknown): v is string => typeof v === 'string' && identifier.test(v);
const record = (v: unknown): Record<string, unknown> | undefined =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;

function parseSnapshot(input: unknown): ReportSnapshot | undefined {
  const value = record(input);
  if (!value || !isInt(value.organizerOffsetMinutes, -840, 840) || !isInt(value.slotDurationMinutes, 1, 4 * DAY) ||
    !Array.isArray(value.days) || !value.days.length || value.days.length > 7 || !value.days.every(x => isInt(x, 0, 6)) ||
    !Array.isArray(value.votes) || value.votes.length > 5000) return;
  const votes: Vote[] = [];
  for (const item of value.votes) {
    const v = record(item);
    if (!v || !isId(v.voterId) || !isInt(v.dayIndex, 0, 6) || !isInt(v.startMinute, 0, DAY - 1) ||
      !isInt(v.durationMinutes, 1, DAY - v.startMinute) || !isInt(v.offsetMinutes, -840, 840)) return;
    votes.push({ voterId: v.voterId, dayIndex: v.dayIndex, startMinute: v.startMinute,
      durationMinutes: v.durationMinutes, offsetMinutes: v.offsetMinutes });
  }
  return { organizerOffsetMinutes: value.organizerOffsetMinutes, slotDurationMinutes: value.slotDurationMinutes,
    days: value.days, votes, truncated: value.truncated === true };
}

function publicConfirmationUrl(env: MailEnv) {
  if (!env.REPORT_PUBLIC_URL) return;
  try {
    const url = new URL(MAIL_CONFIRM_PATH, env.REPORT_PUBLIC_URL);
    if (url.protocol === 'https:' && !url.username && !url.password) return url;
  } catch { /* Not configured. */ }
}

function linkKey(env: MailEnv) {
  const secret = env.REPORT_LINK_SECRET;
  if (!secret || new TextEncoder().encode(secret).length < 32) return;
  return crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

const utf8 = (text: string) => new TextEncoder().encode(text);
const proofMessage = (db: DbConfig, reportId: string) => utf8(JSON.stringify(['scheduler-email-opt-in:v1', db.url.href, reportId]));
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
async function idempotencyKey(db: DbConfig, jobId: string) {
  // A database-local ID must not collide with another environment's ID in Resend.
  const digest = await crypto.subtle.digest('SHA-256', utf8(JSON.stringify([db.url.href, jobId])));
  return `scheduler-report/${hex(new Uint8Array(digest))}`;
}

/** DB owns the lease and a fixed deadline, at most 20h after enqueue (Resend keys last 24h).
 * Retries must receive the original immutable payload and keep the same mail/link config.
 * No failures or provider responses are logged; aggregate counts are safe to report. */
export async function runMailCron(env: MailEnv, fetcher: Fetch = fetch, now = Date.now) {
  const counts = { sent: 0, retry: 0, drop: 0, errors: 0 };
  const db = dbConfig(env);
  const providerKey = env.RESEND_API_KEY?.trim();
  const from = env.REPORT_FROM_EMAIL?.trim();
  if (!db || !providerKey || !from) return counts;
  let jobs: unknown;
  try {
    const result = await callDb(fetcher, db, 'claim_email_reports', []);
    if (!result.ok) throw new Error('Claim failed');
    jobs = await result.json();
    if (!Array.isArray(jobs)) throw new Error('Invalid claim');
  } catch { counts.errors++; return counts; }

  for (const item of jobs) {
    let job: Record<string, unknown> | undefined;
    try { if (typeof item === 'string') job = record(JSON.parse(item)); } catch { /* Invalid payload. */ }
    if (!job || typeof job.jobId !== 'string' || !jobIdentifier.test(job.jobId) || !isId(job.leaseId)) {
      counts.errors++;
      continue;
    }
    let outcome: Outcome = 'drop';
    if (isInt(job.expiresAtMs, 1, Number.MAX_SAFE_INTEGER) && now() < job.expiresAtMs &&
      typeof job.recipient === 'string' && job.recipient.length <= 254 && /^[^\s@<>]+@[^\s@<>]+$/.test(job.recipient)) {
      try {
        let mail: Mail | undefined;
        if (job.kind === 'summary') {
          const snapshot = parseSnapshot(job.snapshot);
          if (snapshot) mail = renderSummaryEmail(snapshot);
        } else if (job.kind === 'verification' && isId(job.reportId)) {
          const url = publicConfirmationUrl(env);
          const key = url && await linkKey(env);
          if (url && key) {
            const proof = await crypto.subtle.sign('HMAC', key, proofMessage(db, job.reportId));
            // Fragments are never sent in HTTP GETs or referrers (including mail prefetches).
            url.hash = `${job.reportId}.${hex(new Uint8Array(proof))}`;
            mail = renderVerificationEmail(url);
          } else outcome = 'retry';
        }
        const key = mail && await idempotencyKey(db, job.jobId);
        if (key && now() < job.expiresAtMs) {
          const result = await fetcher(RESEND, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT),
            headers: { Authorization: `Bearer ${providerKey}`, 'Content-Type': 'application/json',
              'Idempotency-Key': key },
            body: JSON.stringify({ from, to: [job.recipient], ...mail }),
          });
          outcome = result.ok ? 'sent' : [401, 403, 408, 409, 429].includes(result.status) || result.status >= 500 ? 'retry' : 'drop';
        }
      } catch { outcome = 'retry'; }
      if (outcome === 'retry' && now() >= job.expiresAtMs) outcome = 'drop';
    }
    try {
      const result = await callDb(fetcher, db, 'finish_email_report', [job.jobId, job.leaseId, outcome]);
      if (!result.ok || await result.json() !== true) throw new Error('Finish failed');
      counts[outcome]++;
    } catch { counts.errors++; }
  }
  return counts;
}

function page(body: string, status = 200, nonce?: string) {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Scheduling email opt-in</title><main><h1>Scheduling email opt-in</h1>${body}</main></html>`, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': `default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'${nonce ? `; script-src 'nonce-${nonce}'` : ''}`,
      ...(status === 405 ? { Allow: 'GET, HEAD, POST' } : {}),
    },
  });
}

export async function handleMailConfirmation(request: Request, env: MailEnv, fetcher: Fetch = fetch): Promise<Response> {
  if (request.method === 'HEAD') return new Response(null, { headers: page('').headers });
  if (request.method === 'GET') {
    const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
    // No input is interpolated into HTML. Without JS the only button remains disabled.
    return page(`<p id="instructions">Open the confirmation link in a browser with JavaScript enabled.</p>
<form action="${MAIL_CONFIRM_PATH}" method="post"><input type="hidden" name="proof"><button disabled>Confirm</button></form>
<script nonce="${nonce}">
const proof = location.hash.slice(1);
if (/^[A-Za-z0-9_-]{1,128}\\.[a-f0-9]{64}$/.test(proof)) {
  history.replaceState(null, '', '${MAIL_CONFIRM_PATH}');
  document.querySelector('input').value = proof;
  document.querySelector('button').disabled = false;
  document.querySelector('#instructions').textContent = 'Select Confirm to opt in to a scheduling summary.';
}
</script>`, 200, nonce);
  }
  if (request.method !== 'POST') return page('<p>Method not allowed.</p>', 405);
  const invalid = () => page('<p>This confirmation link is invalid or expired.</p>', 400);
  const unavailable = () => page('<p>Confirmation is temporarily unavailable. Reopen the link and try again later.</p>', 503);
  if (request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded') return invalid();
  try {
    // Bound reads even when Content-Length is absent or untrusted.
    const reader = request.body?.getReader();
    if (!reader) return invalid();
    const decoder = new TextDecoder();
    let body = '';
    let size = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 512) { await reader.cancel(); return invalid(); }
      body += decoder.decode(chunk.value, { stream: true });
    }
    const forms = new URLSearchParams(body + decoder.decode());
    const match = forms.get('proof')?.match(/^([A-Za-z0-9_-]{1,128})\.([a-f0-9]{64})$/);
    if (!match || forms.size !== 1) return invalid();
    const [, reportId, signature] = match;
    const db = dbConfig(env);
    const key = db && await linkKey(env);
    if (!db || !key) return unavailable();
    const bytes = Uint8Array.from(signature.match(/../g)!, pair => Number.parseInt(pair, 16));
    if (!await crypto.subtle.verify('HMAC', key, bytes, proofMessage(db, reportId))) return invalid();
    const result = await callDb(fetcher, db, 'confirm_email_report', [reportId]);
    if (!result.ok) return unavailable();
    const accepted: unknown = await result.json();
    if (accepted === false) return invalid();
    if (accepted !== true) return unavailable();
    return page('<p>Confirmed. You opted in to receive a scheduling summary.</p>');
  } catch { return unavailable(); }
}
