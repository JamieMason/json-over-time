import { expect, test } from 'vitest';
import type { JsonValue } from '../../src/index.js';
import { checkOutput, createRunner, findWorkload, geometricMean, median, workloads } from './workloads.js';

test('the workloads deliver whole items or direct fields across chunk boundaries', () => {
  const json = '[{"id":1,"child":{"id":2}},{"child":{"id":3},"id":"🌱"}]';
  for (const name of ['events', 'id']) {
    const workload = { ...findWorkload(name), chunkSize: 1 };
    const parse = createRunner(workload, new TextEncoder().encode(json));
    checkOutput(JSON.parse(json), workload.field, parse);
  }
  expect(new Set(workloads.map((w) => w.name)).size).toBe(workloads.length);
  expect(() => findWorkload('missing')).toThrow('Unknown workload');
});

test('the reference checks prototypes, own properties and signed zero', () => {
  const rows: JsonValue[] = JSON.parse('[{"__proto__":-0,"child":{"x":2}}]');
  const row = Object.assign(Object.create(null), rows[0]);
  expect(() => checkOutput(rows, undefined, (emit) => emit(row, '0'))).toThrow('Value differs');
  checkOutput(rows, '__proto__', (emit) => emit(-0, '0.__proto__'));
  expect(() => checkOutput(rows, '__proto__', (emit) => emit(0, '0.__proto__'))).toThrow('Value differs');
  expect(() => checkOutput(rows, 'missing', (emit) => emit(null, '0.missing'))).toThrow('containing missing');
});

test('wrong paths, wrong order, extra values and missing results fail verification', () => {
  const rows = [{ id: 1 }, { id: 2 }];
  expect(() => checkOutput(rows, 'id', (emit) => emit(1, '0.child.id'))).toThrow('Expected path 0.id');
  expect(() => checkOutput(rows, 'id', (emit) => emit(2, '1.id'))).toThrow('Expected path 0.id');
  expect(() => checkOutput([], undefined, (emit) => emit(null, '0'))).toThrow('Unexpected extra result');
  expect(() => checkOutput(rows, 'id', (emit) => emit(1, '0.id'))).toThrow('Expected 2 results');
});

test('the median discards outliers without reordering the recorded samples', () => {
  const samples = [400, 2, 1];
  expect(median(samples)).toBe(2);
  expect(samples).toEqual([400, 2, 1]);
});

test('doubling throughput on one workload offsets halving it on another', () => {
  expect(geometricMean([25, 100, 200])).toBeCloseTo(geometricMean([50, 100, 100]));
});
