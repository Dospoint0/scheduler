// Public intake, separate from authenticated voice, billing and scheduled summaries.
export interface BugEnv {
  VOICE_ALLOWED_ORIGIN: string;
  BUG_REPORT_TO?: string;
  REPORT_FROM_EMAIL?: string;
  RESEND_API_KEY?: string;
  BUG_LIMIT?: RateLimit;
}

const apps = ['scheduler', 'wallprayer', 'spinal-board'];
const maxBytes = 32768;

export async function handleBug(request: Request, env: BugEnv, deliver = fetch) {
  const origin = request.headers.get('Origin');
  if (!origin || origin !== env.VOICE_ALLOWED_ORIGIN) return new Response(null, { status: 403 });
  const headers = {
    'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Cache-Control': 'no-store',
    'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type',
  };
  const reply = (status: number) => new Response(null, { status, headers });
  if (request.method === 'OPTIONS') return reply(204);
  if (request.method !== 'POST') return reply(405);
  if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') return reply(415);
  const size = Number(request.headers.get('Content-Length'));
  if (!size || size > maxBytes || !request.body) return reply(413);
  const { BUG_REPORT_TO: to, REPORT_FROM_EMAIL: from, RESEND_API_KEY: key, BUG_LIMIT: limiter } = env;
  if (!to || !from || !key || !limiter) return reply(503);

  try {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (!(await limiter.limit({ key: ip })).success) return reply(429);
    const data = await request.json<Record<string, unknown>>().catch(() => null);
    if (!data) return reply(400);
    const { app, description, category, logs, id } = data;
    if (typeof app !== 'string' || !apps.includes(app)
      || typeof description !== 'string' || !description.trim() || description.length > 3000
      || typeof category !== 'string' || category.length > 64 || /[\r\n]/.test(category)
      || typeof logs !== 'string' || logs.length > 8000
      || typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) return reply(400);
    const result = await deliver('https://api.resend.com/emails', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': 'bug/' + id },
      body: JSON.stringify({
        from, to: [to], subject: '[' + app + '] Bug report',
        text: [category || 'Uncategorized', description, logs || 'Diagnostics omitted'].join('\n\n'),
      }),
    });
    return reply(result.ok ? 202 : 502);
  } catch {
    return reply(503);
  }
}
