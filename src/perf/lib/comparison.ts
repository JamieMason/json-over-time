import { isDeepStrictEqual } from 'node:util';
import type { JsonObject } from 'type-fest';
import type { JsonListener, JsonValue } from '../../index.js';
import type { Version } from './versions.js';

export interface Workload {
  name: string;
  fixture: string;
  field?: string;
  chunkSize: number;
}

export const workloads: Workload[] = [
  { name: 'events', fixture: 'string-heavy', chunkSize: 65536 },
  { name: 'actor', fixture: 'string-heavy', field: 'actor', chunkSize: 1024 },
  { name: 'id', fixture: 'string-heavy', field: 'id', chunkSize: 65536 },
  { name: 'floats', fixture: 'number-heavy', chunkSize: 256 },
  { name: 'nested', fixture: 'deeply-nested', chunkSize: 65536 },
  { name: 'unicode', fixture: 'non-ascii', chunkSize: 1024 },
  { name: 'tiny', fixture: 'utf8-mixed', chunkSize: 4 },
  { name: 'text', fixture: 'split-64k', field: 'text', chunkSize: 128 },
  { name: 'skip', fixture: 'scan-floats', field: 'id', chunkSize: 65536 },
  { name: 'arrays', fixture: 'scan-arrays', chunkSize: 1024 },
];

// The original parsers also emit the root and every descendant. Keep the
// listener arity at two so all versions build the paths we need to filter.
export function selectEvents(field: string | undefined, emit: JsonListener): JsonListener {
  const suffix = '.' + field;
  return (value, path) => {
    const dot = path.indexOf('.');
    if (field ? dot > 0 && dot === path.length - suffix.length && path.endsWith(suffix) : path && dot === -1) {
      emit(value, path);
    }
  };
}

// Every fixture is an array with exactly one requested value per element.
export function selectedValue(row: JsonValue, field?: string): JsonValue {
  if (!field) return row;
  if (!row || typeof row !== 'object' || Array.isArray(row) || !Object.hasOwn(row, field)) {
    throw new Error(`Expected a record containing ${field}`);
  }
  return (row as JsonObject)[field]!;
}

export function checkOutput(rows: JsonValue[], field: string | undefined, parse: (emit: JsonListener) => void) {
  let count = 0;
  parse((value, path) => {
    const expectedPath = field ? count + '.' + field : String(count);
    if (count >= rows.length) throw new Error(`Unexpected extra result at ${path}`);
    if (path !== expectedPath) throw new Error(`Expected path ${expectedPath}, received ${path}`);
    // The original parsers use null-prototype objects.
    if (!isDeepStrictEqual(value, selectedValue(rows[count]!, field), { skipPrototype: true })) {
      throw new Error(`Value differs from JSON.parse at ${path}`);
    }
    count++;
  });
  if (count !== rows.length) throw new Error(`Expected ${rows.length} results, received ${count}`);
}

export interface Measurement {
  ms: number;
  firstMs: number;
  peakMiB: number;
  mbPerSecond: number;
  samplesMs: number[];
}

export function median(samples: number[]): number {
  return samples.toSorted((a, b) => a - b)[samples.length >> 1]!;
}

export function summarise(results: Map<Version, Measurement[]>) {
  const completed = [];
  for (const [version, cases] of results) {
    if (cases.length !== workloads.length) continue;
    // Give a doubling of throughput the same weight on every workload.
    const mean = Math.exp(cases.reduce((sum, r) => sum + Math.log(r.mbPerSecond), 0) / cases.length);
    completed.push({
      ids: version.ids,
      kind: version.kind,
      mbPerSecond: mean,
      firstMs: Math.max(...cases.map((r) => r.firstMs)),
      peakMiB: Math.max(...cases.map((r) => r.peakMiB)),
      timings: Object.fromEntries(workloads.map((w, i) => [w.name, cases[i]!])),
    });
  }
  const ranking = completed.filter((r) => r.kind !== 'native').sort((a, b) => b.mbPerSecond - a.mbPerSecond);
  const reference = completed.find((r) => r.kind === 'native');
  return { ranking, reference };
}
