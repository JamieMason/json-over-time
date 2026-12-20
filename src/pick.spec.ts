import * as fc from 'fast-check';
import { expect, test } from 'vitest';
import {
  EACH,
  pick,
  selectJson,
  selectValues,
  batchesFromFetch,
  valueBatchesFromStream,
  type JsonEvent,
  type JsonValue,
  type Selector,
} from './index.js';

const encode = (s: string) => new TextEncoder().encode(s);

function collect(json: string, selector: Selector, size = 65536, limit?: number) {
  const events: JsonEvent[] = [];
  const parser = selectJson(selector, (value, path) => events.push([value, path]), limit);
  const bytes = encode(json);
  for (let i = 0; i < bytes.length; i += size) parser.onChunk(bytes.subarray(i, i + size));
  parser.onDone();
  return events;
}

test('pick emits one object when it closes and resets between records and documents', () => {
  const events: JsonEvent[] = [];
  const parser = selectJson([EACH, pick('id', 'actor')], (v, path) => events.push([v, path]));
  parser.onChunk(encode('[{"actor":{"id":1},"id":1,'));
  expect(events).toEqual([]);
  parser.onChunk(encode('"id":2}'));
  expect(events).toStrictEqual([[{ id: 2, actor: { id: 1 } }, '0']]);
  expect(Object.keys(events[0]![0] as object)).toEqual(['id', 'actor']);
  parser.onChunk(encode(',null,[],false,{"actor":null},{},{"other":1}]'));
  parser.onDone();
  parser.onChunk(encode('[{"id":3}]'));
  parser.onDone();
  expect(events.slice(1)).toStrictEqual([
    [{ actor: null }, '4'],
    [{}, '5'],
    [{}, '6'],
    [{ id: 3 }, '0'],
  ]);
});

test('picks at root and under literal names, including empty and special keys', () => {
  const row = '{"__proto__":{"x":1},"constructor":null,"":2,"a.b":-0,"0":false,"other":4}';
  const fields = pick('a.b', '0', 'constructor', '', '__proto__', 'toString', 'a.b');
  const expected = JSON.parse(row);
  delete expected.other;
  for (const size of [1, 32768]) {
    expect(collect(row, [fields], size)).toStrictEqual([[expected, '']]);
    const rows = Array(100).fill(row);
    const json = '{"a.b":[[' + rows.join(',') + ']]}';
    const events = collect(json, ['a.b', EACH, EACH, fields], size);
    expect(events).toStrictEqual(rows.map((_, i) => [expected, 'a.b.0.' + i]));
    for (const [value] of events) expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
  }
  expect(collect('{"a":{"x":1,"y":2}}', ['a', pick('y')])).toStrictEqual([[{ y: 2 }, 'a']]);
});

test('small picks distinguish empty, missing and inherited keys in each position', () => {
  const rows = ['{"x":false,"":0}', '{"":null,"constructor":2}', '{"x":1,"constructor":3}', '{}'];
  const json = '[' + Array(100).fill(rows.join(',')).join(',') + ']';
  const fields = pick('x', '', 'constructor', 'x');
  const expected = (JSON.parse(json) as JsonValue[]).map((row, i) => [row, String(i)]);
  for (const size of [3, 65536]) expect(collect(json, [EACH, fields], size)).toStrictEqual(expected);

  const special = '{"__proto__":{"a":1},"hidden":3}';
  const result = collect(special, [pick('__proto__', 'missing')])[0]![0];
  expect(result).toStrictEqual(JSON.parse('{"__proto__":{"a":1}}'));
  expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
});

test('handles escaped duplicates, nested matches and split UTF-8 identically in native and incremental paths', () => {
  const row = String.raw`{"x":0,"y":[{"x":3}],"\u0078":"🍓","ignored":{"x":4},"y":[false]}`;
  const rows = Array(1200).fill(row);
  const json = '[' + rows.join(',') + ']';
  const expected = rows.map((_, i) => [{ x: '🍓', y: [false] }, String(i)]);
  for (const size of [7, 2048, 1000000]) {
    expect(collect(json, [EACH, pick('x', 'y')], size)).toStrictEqual(expected);
  }
});

test('limits each selected value and validates skipped data even in oversized records', () => {
  const huge = 'a'.repeat(200000);
  const json = JSON.stringify([{ a: 'ab', [huge]: huge, b: true }]);
  const selector = [EACH, pick('a', 'b')] as const;
  expect(collect(json, selector, 8192, 4)).toStrictEqual([[{ a: 'ab', b: true }, '0']]);
  expect(() => collect(json, selector, 8192, 3)).toThrow(RangeError);
  expect(() => collect('[{"a":12345,"a":1}]', selector, 2, 4)).toThrow(RangeError);
  for (const bad of ['[{"a":1,"skip":[1,]}]', '[{"b":2', '[{"a":1,}]']) {
    expect(() => collect(bad, selector)).toThrow(SyntaxError);
  }
});

test('rejects invalid picks and a pick followed by another segment', () => {
  // @ts-expect-error at least one property is required
  expect(() => pick()).toThrow(TypeError);
  // @ts-expect-error numeric keys must be passed as strings
  expect(() => pick('x', 2)).toThrow(TypeError);
  // @ts-expect-error pick is terminal
  expect(() => selectValues([pick('x'), EACH], () => {})).toThrow(TypeError);
});

test('does not replay projected objects after a callback throws', () => {
  const error = new SyntaxError('listener');
  let n = 0;
  const parser = selectValues([EACH, pick('x', 'y')], () => {
    if (++n === 3) throw error;
  });
  expect(() => parser.onChunk(encode(JSON.stringify(Array(500).fill({ x: 1, y: 2 }))))).toThrow(error);
  expect(n).toBe(3);
});

test('stream batches preserve sparse paths, array fields and native batch boundaries', async () => {
  const rows = Array.from({ length: 1200 }, (_, i) => (i % 3 ? { x: [i], skip: true, y: i } : null));
  const json = JSON.stringify(rows);
  const expected = rows.flatMap((r, i) => (r ? [[{ x: r.x, y: r.y }, String(i)]] : []));
  const selector = [EACH, pick('x', 'y')] as const;
  const events = [];
  for await (const batch of await batchesFromFetch(Promise.resolve(new Response(json)), selector))
    events.push(...batch);
  expect(events).toStrictEqual(expected);
  const bytes = encode(json);
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 100) controller.enqueue(bytes.slice(i, i + 100));
      controller.close();
    },
  });
  const values: JsonValue[] = [];
  for await (const batch of valueBatchesFromStream(source, selector, { coalesce: true })) values.push(...batch);
  expect(values).toStrictEqual(expected.map(([v]) => v));
  expect(source.locked).toBe(false);
});

test('agrees with projecting ordinary objects across arbitrary chunk boundaries', () => {
  fc.assert(
    fc.property(fc.jsonValue(), fc.jsonValue(), fc.integer({ min: 1, max: 8000 }), (a, b, size) => {
      const rows = Array.from({ length: 80 }, (_, i) => (i % 2 ? { a, skip: b } : { skip: a, b }));
      const json = JSON.stringify(rows);
      const native: Record<string, JsonValue>[] = JSON.parse(json);
      const expected = native.map((row, i) => [i % 2 ? { a: row['a'] } : { b: row['b'] }, String(i)]);
      expect(collect(json, [EACH, pick('a', 'b')], size)).toStrictEqual(expected);
    }),
    { numRuns: 25 },
  );
});
