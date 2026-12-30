import { isDeepStrictEqual } from 'node:util';
import type { JsonObject } from 'type-fest';
import { EACH, selectJson, type JsonListener, type JsonValue } from '../../index.js';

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

export function findWorkload(name: string) {
  const workload = workloads.find((w) => w.name === name);
  if (!workload) throw new Error(`Unknown workload ${name}. Use pnpm run bench --list to see the choices.`);
  return workload;
}

export function createRunner({ field, chunkSize }: Workload, bytes: Uint8Array) {
  return (emit: JsonListener) => {
    const parser = selectJson(field ? [EACH, field] : [EACH], emit);
    for (let i = 0; i < bytes.length; i += chunkSize) parser.onChunk(bytes.subarray(i, i + chunkSize));
    parser.onDone();
  };
}

// Every fixture is an array with exactly one requested value per element.
function selectedValue(row: JsonValue, field?: string): JsonValue {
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
    if (!isDeepStrictEqual(value, selectedValue(rows[count]!, field))) {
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

// Give a doubling of throughput the same weight on every workload.
export function geometricMean(rates: number[]): number {
  return Math.exp(rates.reduce((sum, rate) => sum + Math.log(rate), 0) / rates.length);
}
