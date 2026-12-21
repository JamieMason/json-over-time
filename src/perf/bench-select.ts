// Run each implementation in its own process to keep JIT feedback independent.
// Usage: pnpm run bench:select [chunk bytes] [odd number of timed runs] [--properties | --pick | --utf8 | --split | --scan]
import { deepStrictEqual } from 'node:assert';
import { spawnSync } from 'node:child_process';
import type { JsonObject, JsonValue } from 'type-fest';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { jsonOverTimeV19 } from '../attempts/v19-value-intern-arena.js';
import * as v20 from '../attempts/v20-native-slices.js';
import { EACH, pick, selectJson, type JsonListener, type JsonParser } from '../index.js';
import { getFixture } from './lib/fixtures.js';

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
const [sizeArg, runsArg, fixture, selection, implementation] = positionals;
const chunkSize = Number(sizeArg ?? 65536);
const runs = Number(runsArg ?? 7);
if (!Number.isSafeInteger(chunkSize) || chunkSize < 1 || !Number.isSafeInteger(runs) || runs < 1 || !(runs % 2))
  throw new Error('Expected a positive chunk size and an odd number of runs');

if (!fixture) {
  console.log(`${process.version} ${process.arch}, ${chunkSize}-byte chunks, ${runs} timed runs per process`);
  console.log('fixture\tselection\tparser\tcount\tmedian ms\tmin ms\tmax ms\tops/s\tMB/s\tfirst ms\tlive Δ MiB');
  for (const [name, fields] of Object.entries(cases())) {
    for (const field of fields) {
      const parsers = implementations(field);
      for (const parser of parsers) {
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

function implementations(field: string) {
  if (values.pick) return ['separate', 'manual', 'pick'];
  if (values.properties || values.utf8 || values.split || values.scan) return ['current'];
  return field === 'rows' ? ['native', 'v19', 'v20', 'current'] : ['v19', 'v20', 'current'];
}

// All benchmark records contain each requested key exactly once. Deliver an
// equivalent object and its index in all three modes, including assembly time.
function createPicker(fields: string, emit: JsonListener): JsonParser {
  const payload = fields === 'id+actor+payload';
  if (implementation === 'pick') {
    return selectJson([EACH, payload ? pick('id', 'actor', 'payload') : pick('id', 'actor')], emit);
  }
  if (implementation === 'manual') {
    return selectJson([EACH], (value, path) => {
      const row = value as JsonObject;
      emit(
        payload
          ? { id: row['id']!, actor: row['actor']!, payload: row['payload']! }
          : { id: row['id']!, actor: row['actor']! },
        path,
      );
    });
  }
  const keys = fields.split('+');
  const pending = new Map<string, JsonObject>();
  const parsers = keys.map((key) =>
    selectJson([EACH, key], (value, path) => {
      const index = path.slice(0, path.indexOf('.'));
      const row = pending.get(index) ?? {};
      row[key] = value;
      if (row['id'] !== undefined && row['actor'] !== undefined && (!payload || row['payload'] !== undefined)) {
        pending.delete(index);
        emit(row, index);
      } else pending.set(index, row);
    }),
  );
  return {
    onChunk(bytes) {
      for (const parser of parsers) parser.onChunk(bytes);
    },
    onDone() {
      for (const parser of parsers) parser.onDone();
      if (pending.size) throw new Error('Unmatched fields');
    },
  };
}

function createParser(emit: JsonListener): JsonParser {
  const key = selection === 'rows' ? '' : selection!;
  if (key.includes('+')) return createPicker(key, emit);
  if (implementation === 'current') return selectJson(key ? [EACH, key] : [EACH], emit);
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

function input(name: string) {
  let json: string;
  if (name === 'scan-floats' || name === 'scan-mixed') {
    // Each skipped array exceeds a default window, so a native batch
    // of whole records cannot hide the cost of reaching the ID.
    const data =
      name === 'scan-floats'
        ? Array.from({ length: 10_000 }, (_, i) => Math.sin(i))
        : Array.from({ length: 4000 }, () => [null, true, -0.35, false, 'a,b', 1e-8]).flat();
    json = JSON.stringify(Array.from({ length: 20 }, (_, id) => ({ data, id })));
  } else if (name === 'scan-keys') {
    // Both levels contain the requested key. The parser must distinguish them.
    json = JSON.stringify(
      Array.from({ length: 50_000 }, (_, id) => ({
        kind: 'abc',
        id,
        active: id % 2 === 0,
        nested: { id: id + 1, extra: 5555 },
      })),
    );
  } else if (name === 'scan-literals') {
    json = '[' + 'true,null,false,'.repeat(80_000) + 'true]';
  } else if (name === 'scan-strings') {
    json = JSON.stringify(Array.from({ length: 200_000 }, (_, i) => 'a,' + (i % 10_000)));
  } else if (name === 'scan-arrays') {
    // The same comma and opening bracket separate inner and outer arrays.
    json = '[' + '[[0,1,2],[3,4,5],[6,7,8]],'.repeat(40_000) + '[]]';
  } else if (name.startsWith('split-')) {
    // The long fields each occupy 90,000 bytes inside the JSON quotes.
    const short = name === 'split-short';
    const text = name === 'split-escaped' ? ('a'.repeat(994) + '"\\\n').repeat(90) : 'a'.repeat(short ? 95 : 90_000);
    json = JSON.stringify(Array.from({ length: short ? 65_536 : 90 }, (_, id) => ({ id, text })));
  } else if (name.startsWith('utf8-')) {
    // Both strings occupy 36 UTF-8 bytes. Keep record boundaries identical.
    const ascii = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const unicode = '🪴日本é'.repeat(3);
    json = JSON.stringify(
      Array.from({ length: 4096 }, (_, id) => ({
        id,
        text: name === 'utf8-unicode' || (name === 'utf8-mixed' && id % 8 === 0) ? unicode : ascii,
      })),
    );
  } else if (name === 'nested-once') {
    // The first row is always scanned individually. Put a nested key in
    // the second row to force a fallback in the first native batch.
    json =
      '[\n  {"payload":0},\n  {\n    "payload":1,"child":{"payload":2}},' + getFixture('string-heavy').json.slice(1);
  } else if (name === 'compact') {
    json = JSON.stringify(
      Array.from({ length: 100_000 }, (_, id) => ({ id, actor: id + 10, repo: id + 20, payload: false })),
    );
  } else if (name === 'short-key' || name === 'matching-value') {
    const value = name === 'short-key' ? 'y' : 'x';
    json = JSON.stringify(Array.from({ length: 100_000 }, (_, x) => ({ x, value, other: x, name: 'abcdef' })));
  } else return getFixture(name);
  return { bytes: new TextEncoder().encode(json), json };
}

function isRecord(value: JsonValue | undefined): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function measure() {
  const { bytes, json } = input(fixture!);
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
  const keys = selection?.includes('+') ? selection.split('+') : undefined;
  if (keys || implementation === 'current') {
    // Keep the reference document and comparison work out of timed and heap samples.
    const rows: JsonValue[] = JSON.parse(json);
    const field = keys || selection === 'rows' ? undefined : selection;
    let i = 0;
    const parser = createParser((row, path) => {
      const source = rows[i];
      deepStrictEqual(path, field ? i + '.' + field : String(i));
      i++;
      if (!keys && !field) return deepStrictEqual(row, source);
      if (!isRecord(source)) throw new Error('Expected an object');
      if (keys) deepStrictEqual(row, Object.fromEntries(keys.map((key) => [key, source[key]])));
      else if (field) deepStrictEqual(row, source[field]);
    });
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      parser.onChunk(bytes.subarray(offset, offset + chunkSize));
    }
    parser.onDone();
    deepStrictEqual(i, expected);
  }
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
