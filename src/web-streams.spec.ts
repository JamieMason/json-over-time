import { expect, test } from 'vitest';
import {
  EACH,
  batchesFromFetch,
  batchesFromStream,
  fromFetch,
  fromStream,
  valuesFromFetch,
  valuesFromStream,
  valueBatchesFromFetch,
  valueBatchesFromStream,
  type JsonEvent,
  type JsonValue,
} from './index.js';

const encode = (text: string) => new TextEncoder().encode(text);

test('fetch streams selected values, closing and unlocking on completion', async () => {
  const response = new Response('[{"id":1},{"id":2}]');
  const reader = (await fromFetch(Promise.resolve(response), [EACH, 'id'])).getReader();
  expect((await reader.read()).value).toEqual([1, '0.id']);
  expect((await reader.read()).value).toEqual([2, '1.id']);
  expect((await reader.read()).done).toBe(true);
  expect(response.body?.locked).toBe(false);
  await expect(fromFetch(Promise.resolve(new Response(null)), [EACH])).rejects.toThrow(/no body/);
});

test('the empty selector delivers the root once', async () => {
  const reader = fromStream(new Response('[1]').body!, []).getReader();
  expect((await reader.read()).value).toEqual([[1], '']);
  expect((await reader.read()).done).toBe(true);
});

test('a missing selector fails before locking the source', async () => {
  const response = new Response('[1]');
  // @ts-expect-error Exercise JavaScript callers without a selector.
  expect(() => fromStream(response.body!)).toThrow(TypeError);
  // @ts-expect-error The fetch adapter also requires a selector.
  await expect(fromFetch(Promise.resolve(response))).rejects.toThrow(TypeError);
  expect(response.body?.locked).toBe(false);
});

test('avoids reading ahead and propagates cancellation', async () => {
  let reads = 0;
  let reason;
  const source = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        reads++;
        controller.enqueue(encode(reads === 1 ? '[1,2,' : '3,'));
      },
      cancel(r) {
        reason = r;
      },
    },
    { highWaterMark: 0 },
  );
  const reader = fromStream(source, [EACH]).getReader();
  expect(reads).toBe(0);
  expect((await reader.read()).value).toEqual([1, '0']);
  expect((await reader.read()).value).toEqual([2, '1']);
  expect(reads).toBe(1);
  await reader.cancel('enough');
  expect(reason).toBe('enough');
  expect(source.locked).toBe(false);
});

test('pauses within a large chunk, before a later invalid window', async () => {
  const source = new Response('[1,' + ' '.repeat(70000) + '!]').body!;
  const reader = fromStream(source, [EACH]).getReader();
  expect((await reader.read()).value).toEqual([1, '0']);
  await expect(reader.read()).rejects.toThrow(SyntaxError);
  expect(source.locked).toBe(false);
});

test('input can end on a root number after empty chunks', async () => {
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      for (const s of ['', '-1', 'e', '2']) c.enqueue(encode(s));
      c.close();
    },
  });
  const reader = fromStream(source, []).getReader();
  expect((await reader.read()).value).toEqual([-100, '']);
  expect((await reader.read()).done).toBe(true);
});

test('cancels on parse failure and forwards input errors', async () => {
  let reason;
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(encode('[1234,'));
    },
    cancel(r) {
      reason = r;
    },
  });
  const reader = fromStream(source, [EACH], 3).getReader();
  await expect(reader.read()).rejects.toThrow(RangeError);
  expect(reason).toBeInstanceOf(RangeError);
  expect(source.locked).toBe(false);
  const broken = new ReadableStream<Uint8Array>({
    pull(c) {
      c.error(new Error('network'));
    },
  });
  await expect(fromStream(broken, [EACH]).getReader().read()).rejects.toThrow('network');
  expect(broken.locked).toBe(false);
});

test('can cancel while waiting for a chunk', async () => {
  const source = new ReadableStream<Uint8Array>();
  const reader = fromStream(source, [EACH]).getReader();
  const pending = reader.read();
  await reader.cancel();
  expect((await pending).done).toBe(true);
  expect(source.locked).toBe(false);
});

test('a fetch batch contains the same selected events in source order', async () => {
  const json = '[{"a":null,"a":-0},{},{"a":[1,2]},{"a":"🙂"}]';
  const response = new Response(json);
  const stream = await batchesFromFetch(Promise.resolve(response), [EACH, 'a']);
  const batches: JsonEvent[][] = [];
  for await (const batch of stream) batches.push(batch);
  expect(batches).toStrictEqual([
    [
      [null, '0.a'],
      [-0, '0.a'],
      [[1, 2], '2.a'],
      ['🙂', '3.a'],
    ],
  ]);
  expect(response.body?.locked).toBe(false);
  await expect(batchesFromFetch(Promise.resolve(new Response(null)), [EACH])).rejects.toThrow(/no body/);
});

test('batch delivery skips empty windows and completes a number at EOF', async () => {
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      for (const chunk of ['', '-1', '', 'e+', '2']) c.enqueue(encode(chunk));
      c.close();
    },
  });
  const reader = batchesFromStream(source, []).getReader();
  expect((await reader.read()).value).toStrictEqual([[-100, '']]);
  expect((await reader.read()).done).toBe(true);
  expect(source.locked).toBe(false);
  const empty = batchesFromStream(new Response('[{},{}]').body!, [EACH, 'missing']);
  expect((await empty.getReader().read()).done).toBe(true);
});

test('a batch is delivered without waiting for the next source chunk', async () => {
  let reads = 0;
  let reason;
  const chunks = ['["abc",1,2,"de', 'f",3,'];
  const source = new ReadableStream<Uint8Array>(
    {
      pull(c) {
        c.enqueue(encode(chunks[reads++]!));
      },
      cancel(r) {
        reason = r;
      },
    },
    { highWaterMark: 0 },
  );
  const reader = batchesFromStream(source, [EACH]).getReader();
  expect(reads).toBe(0);
  const first = (await reader.read()).value;
  expect(reads).toBe(1);
  expect((await reader.read()).value).toStrictEqual([
    ['def', '3'],
    [3, '4'],
  ]);
  expect(first).toStrictEqual([
    ['abc', '0'],
    [1, '1'],
    [2, '2'],
  ]);
  expect(reads).toBe(2);
  await reader.cancel('enough');
  expect(reason).toBe('enough');
  expect(source.locked).toBe(false);
});

test('bounded windows of one oversized input chunk preserve every event and path', async () => {
  const rows = Array.from({ length: 6000 }, (_, i) => ({ x: [i, '🍎'.repeat(6)] }));
  const source = new Response(JSON.stringify(rows)).body!;
  const batches: JsonEvent[][] = [];
  for await (const batch of batchesFromStream(source, [EACH, 'x'])) {
    expect(batch.length).toBeGreaterThan(0);
    batches.push(batch);
  }
  expect(batches.length).toBeGreaterThan(1);
  expect(batches.flat()).toStrictEqual(rows.map((row, i) => [row.x, i + '.x']));
  expect(source.locked).toBe(false);
});

test('breaking out of a batch stream cancels before parsing the next window', async () => {
  let cancelled = false;
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(encode('[1,2,' + ' '.repeat(70000) + '!'));
    },
    cancel() {
      cancelled = true;
    },
  });
  for await (const batch of batchesFromStream(source, [EACH])) {
    expect(batch).toEqual([
      [1, '0'],
      [2, '1'],
    ]);
    break;
  }
  expect(cancelled).toBe(true);
  expect(source.locked).toBe(false);
});

test('a failing window rejects the batch and cancels the input with the same error', async () => {
  let reason;
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(encode('[1,2,'));
      c.enqueue(encode('3,1234,'));
    },
    cancel(error) {
      reason = error;
    },
  });
  const batches = await batchesFromFetch(Promise.resolve(new Response(source)), [EACH], 3);
  const reader = batches.getReader();
  expect((await reader.read()).value).toEqual([
    [1, '0'],
    [2, '1'],
  ]);
  await expect(reader.read()).rejects.toThrow(RangeError);
  expect(reason).toBeInstanceOf(RangeError);
  await expect(reader.closed).rejects.toBe(reason);
  expect(source.locked).toBe(false);
});

test('a batch reader reports incomplete input at EOF even after earlier results', async () => {
  const source = new Response('[true,false,').body!;
  const reader = batchesFromStream(source, [EACH]).getReader();
  expect((await reader.read()).value).toEqual([
    [true, '0'],
    [false, '1'],
  ]);
  await expect(reader.read()).rejects.toThrow(SyntaxError);
  expect(source.locked).toBe(false);
});

test('valuesFromFetch returns raw matches, including nulls, arrays and repeated keys', async () => {
  const response = new Response('[{"a":null,"a":[1,2]}, {}, {"a":false},{"a":-0},{"a":{"b":3}}]');
  const values: JsonValue[] = [];
  for await (const value of await valuesFromFetch(Promise.resolve(response), [EACH, 'a'])) values.push(value);
  expect(values).toStrictEqual([null, [1, 2], false, -0, { b: 3 }]);
  expect(response.body?.locked).toBe(false);
  await expect(valuesFromFetch(Promise.resolve(new Response(null)), [EACH])).rejects.toThrow(/no body/);
});

test('native value batches preserve the first match, nested arrays and window tails', async () => {
  const rows = Array.from({ length: 12000 }, (_, i) => [i, [i, '🍇']]);
  const response = new Response(JSON.stringify({ rows }));
  const batches: JsonValue[][] = [];
  for await (const batch of await valueBatchesFromFetch(Promise.resolve(response), ['rows', EACH])) {
    expect(batch.length).toBeGreaterThan(0);
    batches.push(batch);
  }
  expect(batches.length).toBeGreaterThan(1);
  expect(batches.flat()).toStrictEqual(rows);
  expect(response.body?.locked).toBe(false);
});

test('value batches preserve order when a match finishes before a native batch', async () => {
  const middle = Array(512).fill('1,-0,null').join(',');
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      for (const part of ['["a', 'b",' + middle + ',["c', 'd"]]']) c.enqueue(encode(part));
      c.close();
    },
  });
  const reader = valueBatchesFromStream(source, [EACH]).getReader();
  const first = (await reader.read()).value!;
  expect(first).toStrictEqual(JSON.parse('["ab",' + middle + ']'));
  first.length = 0;
  expect((await reader.read()).value).toStrictEqual([['cd']]);
  expect((await reader.read()).done).toBe(true);
});

test('value batches project properties without filling gaps or losing duplicates', async () => {
  const row = '{"x":1,"x":2}';
  const large = Array.from({ length: 500 }, (_, i) => (i % 2 ? { x: [i] } : {}));
  const prefix = JSON.stringify(large).slice(0, -1);
  const stream = valueBatchesFromStream(new Response(prefix + ',' + row + ',{"x":null}]').body!, [EACH, 'x']);
  const values: JsonValue[] = [];
  for await (const batch of stream) values.push(...batch);
  expect(values).toStrictEqual([...large.flatMap((r) => (r.x ? [r.x] : [])), 1, 2, null]);
});

test('value batches respect demand, skip empty chunks and forward cancellation', async () => {
  let reads = 0;
  let reason;
  const source = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        controller.enqueue(encode(['[{},', '{"x":"a"},{"x":null},', '{"x":3}]'][reads++]!));
      },
      cancel(r) {
        reason = r;
      },
    },
    { highWaterMark: 0 },
  );
  const reader = valueBatchesFromStream(source, [EACH, 'x']).getReader();
  expect(reads).toBe(0);
  expect((await reader.read()).value).toStrictEqual(['a', null]);
  expect(reads).toBe(2);
  await reader.cancel('stop');
  expect(reason).toBe('stop');
  expect(source.locked).toBe(false);
});

test('valuesFromStream cancels the source when iteration stops', async () => {
  let cancelled = false;
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(encode('[null,1,'));
    },
    cancel() {
      cancelled = true;
    },
  });
  for await (const value of valuesFromStream(source, [EACH])) {
    expect(value).toBeNull();
    break;
  }
  expect(cancelled).toBe(true);
  expect(source.locked).toBe(false);
});

test('both value stream modes validate limits, malformed input and root numbers at EOF', async () => {
  for (const read of [valuesFromStream, valueBatchesFromStream]) {
    const input = new Response('[12345]').body!;
    await expect(read(input, [EACH], 4).getReader().read()).rejects.toThrow(RangeError);
    expect(input.locked).toBe(false);
    const incomplete = new Response('{"a":').body!;
    await expect(read(incomplete, ['a']).getReader().read()).rejects.toThrow(SyntaxError);
    expect(incomplete.locked).toBe(false);
    const reader = read(new Response('-1e2').body!, []).getReader();
    expect((await reader.read()).value).toStrictEqual(read === valuesFromStream ? -100 : [-100]);
    expect((await reader.read()).done).toBe(true);
  }
});
