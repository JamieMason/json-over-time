// Run each implementation in its own process to keep JIT feedback independent.
// Usage: pnpm run bench:select [chunk bytes] [odd number of timed runs]
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { jsonOverTimeV19 } from '../attempts/v19-value-intern-arena.js';
import * as v20 from '../attempts/v20-native-slices.js';
import { EACH, selectJson, type JsonListener, type JsonParser } from '../index.js';
import { getFixture } from './lib/fixtures.js';

const [sizeArg, runsArg, fixture, selection, implementation] = process.argv.slice(2);
const chunkSize = Number(sizeArg ?? 65536);
const runs = Number(runsArg ?? 7);
if (!Number.isSafeInteger(chunkSize) || chunkSize < 1 || !Number.isSafeInteger(runs) || runs < 1 || !(runs % 2))
  throw new Error('Expected a positive chunk size and an odd number of runs');

if (!fixture) {
  console.log(`${process.version} ${process.arch}, ${chunkSize}-byte chunks, ${runs} timed runs per process`);
  console.log('fixture\tselection\tparser\tcount\tmedian ms\tmin ms\tmax ms\tops/s\tMB/s\tfirst ms\tlive Δ MiB');
  for (const name of ['string-heavy', 'number-heavy', 'deeply-nested', 'non-ascii']) {
    for (const field of name === 'string-heavy' ? ['rows', 'actor', 'payload'] : ['rows']) {
      for (const parser of field === 'rows' ? ['native', 'v19', 'v20', 'v21'] : ['v19', 'v20', 'v21']) {
        const child = spawnSync(
          process.execPath,
          ['--expose-gc', fileURLToPath(import.meta.url), String(chunkSize), String(runs), name, field, parser],
          { stdio: 'inherit' },
        );
        if (child.error) throw child.error;
        if (child.status !== 0) throw new Error(`Benchmark failed for ${name} ${field} ${parser}`);
      }
    }
  }
} else {
  measure();
}

function createParser(emit: JsonListener): JsonParser {
  const key = selection === 'rows' ? '' : selection!;
  if (implementation === 'v21') return selectJson(key ? [EACH, key] : [EACH], emit);
  if (implementation === 'v20') return v20.selectJson(key ? [v20.EACH, key] : [v20.EACH], emit);
  const suffix = '.' + key;
  return jsonOverTimeV19((value, path) => {
    // Filter the all-events parser to exactly index or index.key.
    const dot = path.indexOf('.');
    if (key ? dot === path.length - suffix.length && path.endsWith(suffix) : path && dot === -1) emit(value, path);
  });
}

function liveHeap(): number {
  globalThis.gc!();
  return process.memoryUsage().heapUsed;
}

function median(samples: number[]): number {
  return samples.sort((a, b) => a - b)[samples.length >> 1]!;
}

function measure() {
  const { bytes, json } = getFixture(fixture!);
  const expected: number = JSON.parse(json).length;
  function run(sample?: () => void) {
    const start = performance.now();
    let count = 0;
    let first = 0;
    if (implementation === 'native') {
      const rows = JSON.parse(new TextDecoder().decode(bytes));
      first = performance.now() - start;
      sample?.();
      count = rows.length;
    } else {
      const parser = createParser(() => {
        if (count++ === 0) first = performance.now() - start;
      });
      for (let i = 0; i < bytes.length; i += chunkSize) {
        if (sample && i + chunkSize >= bytes.length) sample();
        parser.onChunk(bytes.subarray(i, i + chunkSize));
      }
      parser.onDone();
    }
    const elapsed = performance.now() - start;
    if (count !== expected) throw new Error(`Expected ${expected} matches, got ${count}`);
    return { first, elapsed };
  }

  for (let i = 0; i < 3; i++) run();
  // Untimed samples just before the final chunk, or while the native result
  // is live. These exclude the fixture, transient garbage and external buffers.
  const deltas: number[] = [];
  for (let i = 0; i < 3; i++) {
    const before = liveHeap();
    run(() => {
      deltas.push(liveHeap() - before);
    });
  }
  liveHeap();
  const timings = Array.from({ length: runs }, () => run());
  const times = timings.map((t) => t.elapsed);
  const ms = median(times);
  console.log(
    [
      fixture,
      selection,
      implementation,
      expected,
      ms.toFixed(2),
      times[0]!.toFixed(2),
      times.at(-1)!.toFixed(2),
      (1000 / ms).toFixed(2),
      (bytes.length / ms / 1000).toFixed(1),
      median(timings.map((t) => t.first)).toFixed(3),
      (median(deltas) / 1024 ** 2).toFixed(2),
    ].join('\t'),
  );
}
