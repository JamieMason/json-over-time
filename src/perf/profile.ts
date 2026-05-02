import type { JsonValue } from 'type-fest';
import { getFixture } from './lib/fixtures.js';
import { ATTEMPTS, CHAMPION } from '../attempts/registry.js';

// Args: [fixture] [listener] [targetMs] [attemptId]
// attemptId defaults to CHAMPION.id; pass an explicit id (e.g. "v13") to
// profile a non-champion attempt without temporarily promoting it.
const fixtureName = process.argv[2] ?? 'string-heavy';
const listenerName = process.argv[3] ?? '0arg';
const targetMs = Number(process.argv[4] ?? 5000);
const attemptId = process.argv[5] ?? CHAMPION.id;

const attempt = ATTEMPTS.find((a) => a.id === attemptId) ?? CHAMPION;

const fixture = getFixture(fixtureName);
const listener =
  listenerName === '2arg' ? (_v: JsonValue, _p: string) => {} : () => {};

// Warm-up: 3 iterations.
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

const totalBytes = iters * fixture.bytes.length;
const opsPerSec = (iters / elapsed) * 1000;
const mbPerSec = (totalBytes / 1e6 / elapsed) * 1000;

console.error(
  `[${attempt.id}] ${fixtureName} · ${listenerName}: ` +
    `${iters} iters in ${elapsed}ms = ${opsPerSec.toFixed(2)} ops/sec, ${mbPerSec.toFixed(1)} MB/s`,
);
