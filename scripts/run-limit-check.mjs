/**
 * Runs the live abuse-limit check against a real database.
 *
 *   node scripts/run-limit-check.mjs
 *
 * Separate from `run-checks.mjs` because it needs the network and creates real
 * events; see `scripts/check-limits.mts`.
 */

import { createServer } from 'vite';

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
});

let failed = false;
try {
  await server.ssrLoadModule('/scripts/check-limits.mts');
} catch (error) {
  failed = true;
  console.error('FAIL scripts/check-limits.mts');
  console.error(error);
} finally {
  await server.close();
}

process.exit(failed ? 1 : 0);
