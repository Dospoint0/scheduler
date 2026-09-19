/**
 * Checks the deal between the module and the app about capacity refusals.
 *
 *   node scripts/run-checks.mjs   (this file is part of it)
 *
 * The module answers every abuse limit with one sentence and the app recognises
 * it by a phrase inside it. Nothing at build time ties the two together, so this
 * reads the module's source and compares.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { SERVICE_UNAVAILABLE_MESSAGE, isServiceUnavailable } from '../src/lib/errors.ts';

const moduleSource = readFileSync(
  new URL('../spacetimedb/src/index.ts', import.meta.url),
  'utf8'
);

const declared = /const SERVICE_UNAVAILABLE_MESSAGE = '([^']*)'/.exec(moduleSource);
assert.ok(declared, 'the module should still declare SERVICE_UNAVAILABLE_MESSAGE');
assert.equal(
  declared[1],
  SERVICE_UNAVAILABLE_MESSAGE,
  'the app and the module must show the same sentence'
);

assert.ok(
  isServiceUnavailable(new Error(SERVICE_UNAVAILABLE_MESSAGE)),
  'the plain sentence should be recognised'
);
assert.ok(
  isServiceUnavailable(new Error(`Reducer failed: ${SERVICE_UNAVAILABLE_MESSAGE}`)),
  'a wrapped sentence should be recognised'
);
assert.ok(
  !isServiceUnavailable(new Error('session full')),
  'an ordinary refusal is not a capacity failure'
);
assert.ok(
  !isServiceUnavailable(new Error('event not found')),
  'a missing session is not a capacity failure'
);
assert.ok(!isServiceUnavailable(undefined), 'a missing error is not a capacity failure');

console.log('error message contract checks passed');
