import { expect, test } from 'vitest';
import type { JsonValue } from '../index.js';
import { checkOutput, median, selectEvents, summarise, workloads, type Measurement } from './lib/comparison.js';

test('the event adapter delivers only whole array items or their direct properties', () => {
  const paths = ['0.id', '0.child.id', '0.child', '0', '1.id', '1.ids', '1', ''];
  function collect(field?: string) {
    const selected: string[] = [];
    const filter = selectEvents(field, (_, path) => selected.push(path));
    expect(filter.length).toBe(2);
    for (const path of paths) filter(null, path);
    return selected;
  }
  expect(collect()).toEqual(['0', '1']);
  expect(collect('id')).toEqual(['0.id', '1.id']);
});

test('the reference accepts null-prototype records and compares their contents strictly', () => {
  const rows: JsonValue[] = JSON.parse('[{"__proto__":-0,"child":{"x":2}}]');
  const row = Object.assign(Object.create(null), rows[0]);
  checkOutput(rows, undefined, (emit) => emit(row, '0'));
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

test('rank complete streaming results by geometric mean and separate the native reference', () => {
  function sample(mbPerSecond: number): Measurement {
    return { mbPerSecond, peakMiB: 8, firstMs: 0.4, samplesMs: [1], ms: 1 };
  }
  const mixed = workloads.map(() => sample(2));
  mixed[0] = { ...sample(4), firstMs: 0.8 };
  mixed[1] = { ...sample(1), peakMiB: 16 };
  const { ranking, reference } = summarise(
    new Map([
      [{ kind: 'events', ids: ['a'] }, mixed],
      [{ kind: 'selector', ids: ['b', 'c'], module: 'b' }, workloads.map(() => sample(3))],
      [{ kind: 'events', ids: ['failed'] }, mixed.slice(1)],
      [{ kind: 'native', ids: ['native'] }, workloads.map(() => sample(99))],
    ]),
  );
  expect(ranking.map((row) => row.ids)).toEqual([['b', 'c'], ['a']]);
  expect(ranking[1]!.mbPerSecond).toBeCloseTo(2);
  expect(ranking[1]!.firstMs).toBe(0.8);
  expect(ranking[1]!.peakMiB).toBe(16);
  expect(reference!.mbPerSecond).toBeCloseTo(99);
});
