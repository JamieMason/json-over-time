import { expect, test } from 'vitest';
import { EACH, fromFetch, fromStream } from './index.js';

const encode = (text: string) => new TextEncoder().encode(text);

test('fetch streams selected values, closing and unlocking on completion', async () => {
  const response = new Response('[{"id":1},{"id":2}]');
  const reader = (await fromFetch(Promise.resolve(response), [EACH, 'id'])).getReader();
  expect((await reader.read()).value).toEqual([1, '0.id']);
  expect((await reader.read()).value).toEqual([2, '1.id']);
  expect((await reader.read()).done).toBe(true);
  expect(response.body?.locked).toBe(false);
  await expect(fromFetch(Promise.resolve(new Response(null)))).rejects.toThrow(/no body/);
});

test('omitting a selector keeps all events', async () => {
  const reader = fromStream(new Response('[1]').body!).getReader();
  expect((await reader.read()).value).toEqual([1, '0']);
  expect((await reader.read()).value).toEqual([[1], '']);
  expect((await reader.read()).done).toBe(true);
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
