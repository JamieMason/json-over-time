// Single-cell benchmark runner: takes (attempt-id, fixture, listener, ms)
// from argv, runs ~targetMs in a fresh subprocess, prints one line of
// `ops/sec MB/s iters elapsed` to stdout. Used by scripts/bench-isolated.sh
// to capture per-cell numbers without cross-attempt JIT pollution.

import type { JsonValue } from 'type-fest';
import { ATTEMPTS } from '../attempts/registry.js';
import { getFixture } from './lib/fixtures.js';

const attemptId = process.argv[2] ?? 'v00';
const fixtureName = process.argv[3] ?? 'string-heavy';
const listenerName = process.argv[4] ?? '0arg';
const targetMs = Number(process.argv[5] ?? 5000);

const attempt = ATTEMPTS.find((a) => a.id === attemptId);
if (!attempt) {
  console.error(`Unknown attempt: ${attemptId}`);
  process.exit(1);
}

const fixture = getFixture(fixtureName);
const listener =
  listenerName === '2arg' ? (_v: JsonValue, _p: string) => {} : () => {};

// Warm-up: 3 iterations to let TurboFan tier the hot methods.
for (let i = 0; i < 3; i++) {
  const p = attempt.factory(listener);
  p.onChunk(fixture.bytes);
  p.onDone();
}

if (typeof globalThis.gc === 'function') globalThis.gc();

const start = Date.now();
let iters = 0;
while (Date.now() - start < targetMs) {
  const p = attempt.factory(listener);
  p.onChunk(fixture.bytes);
  p.onDone();
  iters++;
}
const elapsed = Date.now() - start;
const opsPerSec = (iters / elapsed) * 1000;
const mbPerSec = ((iters * fixture.bytes.length) / 1e6 / elapsed) * 1000;

// One-line CSV-like for easy aggregation by the shell wrapper.
console.log(
  `${attempt.id}\t${fixtureName}\t${listenerName}\t${opsPerSec.toFixed(3)}\t${mbPerSec.toFixed(2)}\t${iters}\t${elapsed}`,
);
