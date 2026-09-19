/**
 * Runs the live session check against maincloud.
 *
 *   node scripts/run-session-check.mjs
 *
 * Separate from `run-checks.mjs` because it needs the network and mutates the
 * real database; it creates one throwaway event and lets it expire.
 */

import { createServer } from 'vite';

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
});

let failed = false;
try {
  await server.ssrLoadModule('/scripts/check-session.mts');
} catch (error) {
  failed = true;
  console.error('FAIL scripts/check-session.mts');
  console.error(error);
} finally {
  await server.close();
}

process.exit(failed ? 1 : 0);
