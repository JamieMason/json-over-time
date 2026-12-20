import { expect, test } from 'vitest';
import {
  EACH,
  batchesFromStream,
  fromStream,
  pick,
  selectJson,
  selectValues,
  valueBatchesFromFetch,
  valueBatchesFromStream,
  valuesFromStream,
  type JsonValue,
  type StreamOptions,
} from './index.js';

const encode = (text: string) => new TextEncoder().encode(text);

function source(...parts: string[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(encode(part));
      controller.close();
    },
  });
}

async function lengths(stream: ReadableStream<JsonValue[]>) {
  const counts: number[] = [];
  for await (const batch of stream) counts.push(batch.length);
  return counts;
}

test('one large chunk starts small and adjusts to dense and sparse matches', async () => {
  // The initial bracket shifts each number's closing comma to the next window.
  const dense = '[' + '0,'.repeat(512 + 4096);
  const sparse = ' '.repeat(8192) + '1,' + ' '.repeat(9000) + '2]';
  const stream = valueBatchesFromStream(source('', dense + sparse), [EACH]);
  expect(await lengths(stream)).toEqual([511, 4096, 1, 2]);
  const fixed = valueBatchesFromStream(source(dense + sparse), [EACH], { adaptiveWindows: false });
  expect(await lengths(fixed)).toEqual([4610]);
});

test('fixed windows obey the configured limit, including when coalescing', async () => {
  const options = { maxWindowBytes: 8, adaptiveWindows: false, coalesce: true };
  const parts = ['[0,', '1,', '2,', '3,', '4,', '5,6,7,8,9,10]'];
  expect(await lengths(valueBatchesFromStream(source(...parts), [EACH], options))).toEqual([1, 4, 4, 2]);
  const fetch = Promise.resolve(new Response('[' + '1,'.repeat(50000) + '2]'));
  const stream = await valueBatchesFromFetch(fetch, [EACH], { adaptiveWindows: false, maxWindowBytes: 131072 });
  expect(await lengths(stream)).toEqual([50001]);
});

test('cancelling after the first delivery leaves later invalid data unparsed', async () => {
  const doc = '[1,' + ' '.repeat(1100) + '!]';
  const input = source(doc);
  const reader = batchesFromStream(input, [EACH]).getReader();
  expect((await reader.read()).value).toStrictEqual([[1, '0']]);
  await reader.cancel();
  expect(input.locked).toBe(false);
  const fixed = batchesFromStream(source(doc), [EACH], { adaptiveWindows: false }).getReader();
  await expect(fixed.read()).rejects.toThrow(SyntaxError);
});

test('a single large item can span windows while limits still apply to each match', async () => {
  const options = { maxWindowBytes: 3, maxChars: 4 };
  const selector = [EACH, pick('n', 's')] as const;
  const json = '[{"n":1234,"s":"🍓","skip":"' + 'a'.repeat(2000) + '"},{"n":null}]';
  const expected = [{ n: 1234, s: '🍓' }, { n: null }];
  const values: JsonValue[] = [];
  for await (const value of valuesFromStream(source(json), selector, options)) values.push(value);
  expect(values).toStrictEqual(expected);
  const events = [];
  for await (const event of fromStream(source(json), selector, options)) events.push(event);
  expect(events).toStrictEqual(expected.map((v, i) => [v, String(i)]));
  await expect(valuesFromStream(source('[12345]'), [EACH], options).getReader().read()).rejects.toThrow(RangeError);
});

test('tiny and enlarged callback windows preserve UTF-8, paths, validation and parser reuse', () => {
  const rows = Array.from({ length: 3000 }, (_, id) => ({ id, s: '🍓}["\\' }));
  const bytes = encode(JSON.stringify(rows));
  for (const maxWindowBytes of [1, 13, 4096, 131072, 1048576]) {
    const events: unknown[] = [];
    const parser = selectJson([EACH], (v, p) => events.push([v, p]), { maxWindowBytes });
    parser.onChunk(bytes);
    parser.onDone();
    parser.onChunk(encode('[true]'));
    parser.onDone();
    expect(events).toStrictEqual([...rows.map((row, i) => [row, String(i)]), [true, '0']]);
    expect(() => parser.onChunk(encode('[{"x":}]'))).toThrow(SyntaxError);
  }
  const limited = selectValues([EACH], () => {}, { maxWindowBytes: 1, maxChars: 2 });
  expect(() => limited.onChunk(encode('[123]'))).toThrow(RangeError);
});

test.each([0, -1, 1.5, NaN, Infinity, 1048577])(
  'rejects invalid window size %s before locking the source',
  (maxWindowBytes) => {
    const options: StreamOptions = { maxWindowBytes };
    const input = source('[]');
    expect(() => selectValues([EACH], () => {}, options)).toThrow(RangeError);
    expect(() => fromStream(input, undefined, options)).toThrow(RangeError);
    expect(() => valueBatchesFromStream(input, [EACH], options)).toThrow(RangeError);
    expect(input.locked).toBe(false);
  },
);
