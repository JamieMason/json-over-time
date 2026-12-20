import { expect, test } from 'vitest';
import {
  EACH,
  batchesFromStream,
  fromStream,
  valuesFromStream,
  valueBatchesFromStream,
  valueBatchesFromFetch,
  type JsonEvent,
  type JsonValue,
} from './index.js';

const encoder = new TextEncoder();
const encode = (s: string) => encoder.encode(s);
const options = { coalesce: true };

function queued(...chunks: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

async function collect<T>(stream: ReadableStream<T>) {
  const items: T[] = [];
  for await (const item of stream) items.push(item);
  return items;
}

test('coalescing is opt-in and waits until after the first delivery', async () => {
  const source = () => queued(...['[{},', '{"x":1},', '{"x":2},', '{"x":3},', '{"x":4}]'].map(encode));
  const selector = [EACH, 'x'] as const;
  expect(await collect(valueBatchesFromStream(source(), selector))).toEqual([[1], [2], [3], [4]]);
  expect(await collect(valueBatchesFromStream(source(), selector, options))).toEqual([[1], [2, 3, 4]]);
});

test('a paused source cannot hold a completed batch and the pending read resumes in order', async () => {
  let input!: ReadableStreamDefaultController<Uint8Array>;
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      input = c;
      c.enqueue(encode('[1,'));
      c.enqueue(encode('2,3,'));
    },
  });
  const reader = valueBatchesFromStream(source, [EACH], options).getReader();
  expect((await reader.read()).value).toEqual([1]);
  expect((await reader.read()).value).toEqual([2, 3]);
  input.enqueue(encode('4,'));
  input.enqueue(encode('5]'));
  input.close();
  expect((await reader.read()).value).toEqual([4, 5]);
  expect((await reader.read()).done).toBe(true);
  expect(source.locked).toBe(false);
});

test('pending lookahead forwards rejection after the earlier batch', async () => {
  let input!: ReadableStreamDefaultController<Uint8Array>;
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      input = c;
      c.enqueue(encode('[1,'));
      c.enqueue(encode('2,'));
    },
  });
  const reader = valueBatchesFromStream(source, [EACH], options).getReader();
  expect((await reader.read()).value).toEqual([1]);
  expect((await reader.read()).value).toEqual([2]);
  const err = new Error('network');
  input.error(err);
  await Promise.resolve();
  await expect(reader.read()).rejects.toBe(err);
  expect(source.locked).toBe(false);
});

test('cancellation settles an outstanding read and releases the lock', async () => {
  let reads = 0;
  let reason;
  const source = new ReadableStream<Uint8Array>(
    {
      pull(c) {
        if (++reads === 1) c.enqueue(encode('[1,'));
        else if (reads === 2) c.enqueue(encode('2,'));
      },
      cancel(r) {
        reason = r;
      },
    },
    { highWaterMark: 0 },
  );
  const reader = valuesFromStream(source, [EACH], options).getReader();
  expect(reads).toBe(0);
  expect((await reader.read()).value).toBe(1);
  expect(reads).toBe(1);
  expect((await reader.read()).value).toBe(2);
  expect(reads).toBe(3);
  const pending = reader.read();
  await reader.cancel('stop');
  expect((await pending).done).toBe(true);
  expect(source.locked).toBe(false);
  expect(reason).toBe('stop');
});

test('bounds lookahead on tiny reads, even when the source reuses its storage', async () => {
  let i = 0;
  const scratch = new Uint8Array(2);
  const source = new ReadableStream<Uint8Array>(
    {
      pull(c) {
        if (i++ === 0) c.enqueue(encode('[0,'));
        else {
          scratch.set([48 + (i % 10), 44]);
          c.enqueue(scratch);
        }
      },
    },
    { highWaterMark: 0 },
  );
  const reader = valueBatchesFromStream(source, [EACH], options).getReader();
  expect((await reader.read()).value).toEqual([0]);
  const batch = (await reader.read()).value!;
  expect(i).toBeLessThanOrEqual(129);
  expect(batch.length).toBeGreaterThan(1);
  expect(batch).toEqual(Array.from({ length: batch.length }, (_, j) => (j + 2) % 10));
  await reader.cancel();
});

test('handles empty reads, split UTF-8 and oversized lookahead across multiple windows', async () => {
  const long = '🍓'.repeat(40000);
  const string = encode(JSON.stringify(long));
  const input = () =>
    queued(
      encode('[0,'),
      new Uint8Array(),
      string.subarray(0, 3),
      string.subarray(3, 100),
      string.subarray(100),
      encode(',null,'),
      encode('[1,2]]'),
    );
  const expected: JsonValue[] = [0, long, null, [1, 2]];
  const events: JsonEvent[] = expected.map((v, i) => [v, String(i)]);
  expect(await collect(valuesFromStream(input(), [EACH], options))).toStrictEqual(expected);
  expect(await collect(fromStream(input(), [EACH], options))).toStrictEqual(events);
  expect((await collect(batchesFromStream(input(), [EACH], options))).flat()).toStrictEqual(events);
  const response = new Response(input());
  expect((await collect(await valueBatchesFromFetch(Promise.resolve(response), [EACH], options))).flat()).toStrictEqual(
    expected,
  );
  expect(response.body?.locked).toBe(false);
});

test('keeps a whole chunk for the next window when it does not fit', async () => {
  const rows = Array.from({ length: 6000 }, (_, i) => ({ id: i, v: '記事' }));
  const bytes = encode(JSON.stringify(rows));
  const parts: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += 24000) parts.push(bytes.subarray(i, i + 24000));
  const batches = await collect(batchesFromStream(queued(...parts), [EACH, 'id'], options));
  expect(batches.flat()).toStrictEqual(rows.map(({ id }) => [id, id + '.id']));
});

test('enforces the same match limit, syntax and decoding checks in merged windows', async () => {
  for (const [last, error] of [
    [encode('34,5]'), RangeError],
    [encode('x]'), SyntaxError],
    [new Uint8Array([0xc3]), TypeError],
  ] as const) {
    const input = queued(encode('[1,'), encode('12'), last);
    const reader = valueBatchesFromStream(input, [EACH], { coalesce: true, maxChars: 3 }).getReader();
    expect((await reader.read()).value).toEqual([1]);
    await expect(reader.read()).rejects.toThrow(error);
    expect(input.locked).toBe(false);
  }
});

test('does not lose the last number when EOF is read ahead', async () => {
  const input = queued(encode('[1,'), encode('2,'), encode('3]'));
  expect(await collect(valuesFromStream(input, [EACH], options))).toStrictEqual([1, 2, 3]);
  const broken = queued(encode('[1,'), encode('2,'));
  const reader = valueBatchesFromStream(broken, [EACH], options).getReader();
  expect((await reader.read()).value).toEqual([1]);
  expect((await reader.read()).value).toEqual([2]);
  await expect(reader.read()).rejects.toThrow(SyntaxError);
});
