/**
 * Runs the TypeScript check scripts in this directory through Vite's module
 * runner, so they resolve imports exactly the way the app does.
 *
 *   node scripts/run-checks.mjs
 *
 * The scripts assert with `node:assert` and print a line per file they cover.
 */

import { createServer } from 'vite';

const CHECKS = ['/scripts/check-slots.mts', '/scripts/check-errors.mts'];

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
});

let failed = false;
try {
  for (const check of CHECKS) {
    try {
      await server.ssrLoadModule(check);
    } catch (error) {
      failed = true;
      console.error(`FAIL ${check}`);
      console.error(error);
    }
  }
} finally {
  await server.close();
}

process.exitCode = failed ? 1 : 0;
