// One parser and one input per process. Keep compilation, fixture generation
// and the reference document out of the timing and memory measurements.
import { readFileSync } from 'node:fs';
import { ATTEMPTS } from '../attempts/registry.js';
import type { JsonListener, JsonParser, JsonValue } from '../index.js';
import { checkOutput, median, selectedValue, selectEvents, type Measurement, type Workload } from './lib/comparison.js';
import type { Version } from './lib/versions.js';

const [versionArg, workloadArg, file, runs] = process.argv.slice(2);
const version: Version = JSON.parse(versionArg!);
const { field, chunkSize }: Workload = JSON.parse(workloadArg!);
const input = readFileSync(file!);
const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);

async function createRunner(version: Version) {
  if (version.kind === 'native') {
    return (emit: JsonListener) => {
      const rows: JsonValue[] = JSON.parse(new TextDecoder().decode(bytes));
      for (let i = 0; i < rows.length; i++) {
        emit(selectedValue(rows[i]!, field), field ? i + '.' + field : String(i));
      }
    };
  }

  let create: (emit: JsonListener) => JsonParser;
  if (version.kind === 'selector') {
    // EACH is a different symbol in each historical module.
    const parser: typeof import('../select.js') = await import(version.module);
    create = (emit) => parser.selectJson(field ? [parser.EACH, field] : [parser.EACH], emit);
  } else {
    const { factory } = ATTEMPTS.find((attempt) => attempt.id === version.ids[0])!;
    create = (emit) => factory(selectEvents(field, emit));
  }
  return (emit: JsonListener) => {
    const parser = create(emit);
    for (let i = 0; i < bytes.length; i += chunkSize) parser.onChunk(bytes.subarray(i, i + chunkSize));
    parser.onDone();
  };
}

const parse = await createRunner(version);
function run() {
  let count = 0;
  let first = 0;
  const start = performance.now();
  parse((_value, _path) => {
    if (count++ === 0) first = performance.now() - start;
  });
  return { ms: performance.now() - start, first, count };
}

if (runs === '0') {
  checkOutput(JSON.parse(new TextDecoder().decode(bytes)), field, parse);
  process.exit(0);
}

const cold = run();
const peakMiB = process.resourceUsage().maxRSS / 1024;
run();
run();
globalThis.gc!();
const timings = Array.from({ length: Number(runs) }, run);
const rows: JsonValue[] = JSON.parse(new TextDecoder().decode(bytes));
if (cold.count !== rows.length || timings.some((t) => t.count !== rows.length)) {
  throw new Error(`Expected ${rows.length} matches on every run`);
}
checkOutput(rows, field, parse);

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
