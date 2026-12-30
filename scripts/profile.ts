import { getSelectionFixture } from '../benchmarks/parser/fixtures.js';
import { createRunner, findWorkload } from '../benchmarks/parser/workloads.js';

// Profile the same selector and chunk boundaries as the throughput benchmark.
const workload = findWorkload(process.argv[2] ?? 'events');
const targetMs = Number(process.argv[3] ?? 5000);
if (!Number.isSafeInteger(targetMs) || targetMs < 1) throw new Error('Expected a positive duration in milliseconds');

const { bytes } = getSelectionFixture(workload.fixture);
const parse = createRunner(workload, bytes);
let matches = 0;
const count = () => {
  matches++;
};
for (let i = 0; i < 3; i++) parse(count);
const expected = matches / 3;
globalThis.gc?.();

matches = 0;
const start = performance.now();
let iterations = 0;
do {
  parse(count);
  iterations++;
} while (performance.now() - start < targetMs);
const elapsed = performance.now() - start;
if (!expected || matches !== iterations * expected) throw new Error('Unexpected number of matches');
const mbPerSecond = (iterations * bytes.length) / elapsed / 1000;
console.error(`${workload.name}  ${iterations} documents in ${elapsed.toFixed(0)} ms  ${mbPerSecond.toFixed(1)} MB/s`);
