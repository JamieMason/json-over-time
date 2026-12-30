// Run each selection in its own process to keep JIT feedback independent.
// Usage: pnpm run bench:select [chunk bytes] [odd number of timed runs] [--properties | --pick | --utf8 | --split | --scan]
import { spawnSync } from 'node:child_process';
import type { JsonObject, JsonValue } from 'type-fest';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { EACH, pick, selectJson, type JsonListener, type JsonParser } from '../index.js';
import { getSelectionFixture } from './lib/fixtures.js';
import { checkOutput, median } from './lib/workloads.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    properties: { type: 'boolean' },
    pick: { type: 'boolean' },
    utf8: { type: 'boolean' },
    split: { type: 'boolean' },
    scan: { type: 'boolean' },
  },
});
if (Object.values(values).filter(Boolean).length > 1)
  throw new Error('Choose one of --pick, --properties, --utf8, --split or --scan');
const [sizeArg, runsArg, fixture, selection = 'rows'] = positionals;
const chunkSize = Number(sizeArg ?? 65536);
const runs = Number(runsArg ?? 7);
if (!Number.isSafeInteger(chunkSize) || chunkSize < 1 || !Number.isSafeInteger(runs) || runs < 1 || !(runs % 2))
  throw new Error('Expected a positive chunk size and an odd number of runs');

if (!fixture) {
  console.log(`${process.version} ${process.arch}, ${chunkSize}-byte chunks, ${runs} timed runs per process`);
  console.log('fixture\tselection\tcount\tmedian ms\tmin ms\tmax ms\tops/s\tMB/s\tfirst ms\tlive Δ MiB');
  for (const [name, fields] of Object.entries(cases())) {
    for (const field of fields) {
      const child = spawnSync(
        process.execPath,
        ['--expose-gc', fileURLToPath(import.meta.url), String(chunkSize), String(runs), name, field],
        { stdio: 'inherit' },
      );
      if (child.error) throw child.error;
      if (child.status !== 0) throw new Error(`Benchmark failed for ${name} ${field}`);
    }
  }
} else {
  measure();
}

function cases(): Record<string, string[]> {
  if (values.scan)
    return {
      'scan-floats': ['id'],
      'scan-mixed': ['id'],
      'scan-keys': ['id'],
      'scan-literals': ['rows'],
      'scan-strings': ['rows'],
      'scan-arrays': ['rows'],
      'number-heavy': ['rows'],
      'string-heavy': ['id'],
    };
  if (values.split)
    return {
      'split-short': ['rows'],
      'split-long': ['rows', 'text', 'id'],
      'split-escaped': ['text'],
    };
  if (values.utf8) return { 'utf8-ascii': ['rows'], 'utf8-mixed': ['rows'], 'utf8-unicode': ['rows'] };
  if (values.pick)
    return { 'string-heavy': ['id+actor', 'id+actor+payload'], compact: ['id+actor', 'id+actor+payload'] };
  if (values.properties)
    return {
      'string-heavy': ['rows', 'actor', 'payload', 'id'],
      'nested-once': ['payload'],
      'short-key': ['x'],
      'matching-value': ['x'],
    };
  return {
    'string-heavy': ['rows', 'actor', 'payload'],
    'number-heavy': ['rows'],
    'deeply-nested': ['rows'],
    'non-ascii': ['rows'],
  };
}

function createParser(emit: JsonListener): JsonParser {
  if (selection === 'rows') return selectJson([EACH], emit);
  if (!selection.includes('+')) return selectJson([EACH, selection], emit);
  const [first, ...rest] = selection.split('+');
  return selectJson([EACH, pick(first!, ...rest)], emit);
}

function liveHeap(): number {
  globalThis.gc!();
  return process.memoryUsage().heapUsed;
}

function measure() {
  const { bytes, json } = getSelectionFixture(fixture!);
  const expected: number = JSON.parse(json).length;
  function run(sample?: () => void) {
    const start = performance.now();
    let count = 0;
    let first = 0;
    const parser = createParser(() => {
      if (count++ === 0) first = performance.now() - start;
    });
    for (let i = 0; i < bytes.length; i += chunkSize) {
      if (sample && i + chunkSize >= bytes.length) sample();
      parser.onChunk(bytes.subarray(i, i + chunkSize));
    }
    parser.onDone();
    const elapsed = performance.now() - start;
    if (count !== expected) throw new Error(`Expected ${expected} matches, got ${count}`);
    return { first, elapsed };
  }

  for (let i = 0; i < 3; i++) run();
  // Sample live heap before the final chunk, outside the timed runs.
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
  // Compare complete results only after all timing and heap measurements.
  const rows: JsonValue[] = JSON.parse(json);
  const keys = selection.includes('+') ? selection.split('+') : undefined;
  const field = keys || selection === 'rows' ? undefined : selection;
  const expectedRows = keys
    ? rows.map((row) => Object.fromEntries(keys.map((key) => [key, (row as JsonObject)[key]!])))
    : rows;
  checkOutput(expectedRows, field, (emit) => {
    const parser = createParser(emit);
    for (let i = 0; i < bytes.length; i += chunkSize) parser.onChunk(bytes.subarray(i, i + chunkSize));
    parser.onDone();
  });
  console.log(
    [
      fixture,
      selection,
      expected,
      ms.toFixed(2),
      Math.min(...times).toFixed(2),
      Math.max(...times).toFixed(2),
      (1000 / ms).toFixed(2),
      (bytes.length / ms / 1000).toFixed(1),
      median(timings.map((t) => t.first)).toFixed(3),
      (median(deltas) / 1024 ** 2).toFixed(2),
    ].join('\t'),
  );
}
