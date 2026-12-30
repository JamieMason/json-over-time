// Keep fixture generation and the reference document out of the measurements.
import type { JsonValue } from '../index.js';
import { readInput } from './lib/input.js';
import { checkOutput, createRunner, findWorkload, median, type Measurement } from './lib/workloads.js';

const [name, length, runs] = process.argv.slice(2);
const workload = findWorkload(name!);
const bytes = readInput(Number(length));
const parse = createRunner(workload, bytes);

function run() {
  let count = 0;
  let first = 0;
  const start = performance.now();
  parse(() => {
    if (count++ === 0) first = performance.now() - start;
  });
  return { ms: performance.now() - start, first, count };
}

function verify() {
  const rows: JsonValue[] = JSON.parse(new TextDecoder().decode(bytes));
  checkOutput(rows, workload.field, parse);
  return rows.length;
}

if (runs === '0') {
  verify();
} else {
  const cold = run();
  const peakMiB = process.resourceUsage().maxRSS / 1024;
  const warmups = [cold, run(), run()];
  globalThis.gc!();
  const timings = Array.from({ length: Number(runs) }, run);
  const expected = verify();
  if ([...warmups, ...timings].some((t) => t.count !== expected)) {
    throw new Error(`Expected ${expected} matches on every run`);
  }
  const samplesMs = timings.map((t) => t.ms);
  const ms = median(samplesMs);
  const result: Measurement = {
    ms,
    samplesMs,
    firstMs: median(timings.map((t) => t.first)),
    peakMiB,
    mbPerSecond: bytes.length / ms / 1000,
  };
  console.log(JSON.stringify(result));
}
