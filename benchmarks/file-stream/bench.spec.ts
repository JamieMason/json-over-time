import { constants } from 'node:buffer';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { afterAll, expect, test } from 'vitest';
import { prepareEvents, writeFixture } from './fixture.js';
import { consume, delayMs, measure, methods, supported } from './measure.js';

const directory = mkdtempSync(join(tmpdir(), 'file-benchmark-test-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));
const seed = [
  { id: 'a', text: '日本語𐐀' },
  { id: 'b', extra: { n: 2 } },
];
const events = prepareEvents(seed);

test('the file contains whole records and has an exact byte size and decoded length', async () => {
  const fixture = await writeFixture(join(directory, 'size.json'), 1000, events);
  const bytes = readFileSync(fixture.file);
  expect(bytes.byteLength).toBe(1000);
  const json = bytes.toString('utf8');
  expect(fixture.codeUnits).toBe(json.length);
  expect(fixture.codeUnits).toBeLessThan(bytes.byteLength);
  expect(JSON.parse(json)).toEqual(Array.from({ length: fixture.count }, (_, i) => seed[i % seed.length]));
});

test('pacing counts time already spent processing earlier chunks', () => {
  expect(delayMs(100_000, 10, 0)).toBe(10);
  expect(delayMs(200_000, 10, 17)).toBe(3);
  expect(delayMs(300_000, 10, 45)).toBe(0);
  expect(delayMs(400_000, 'unlimited', 0)).toBe(0);
});

test('the whole-document limit applies to UTF-16 code units', () => {
  expect(supported('response.json()', constants.MAX_STRING_LENGTH)).toBe(true);
  expect(supported('response.json()', constants.MAX_STRING_LENGTH + 1)).toBe(false);
  expect(supported('json-over-time', constants.MAX_STRING_LENGTH + 1)).toBe(true);
});

test.each(methods)('%s delivers the correct events while the final chunk is withheld', async (method) => {
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      source = controller;
    },
  });
  const seen: unknown[] = [];
  const done = consume(new Response(body), method, (batch) => seen.push(...batch));
  source.enqueue(Buffer.from('[{"id":"a"},'));
  await setImmediate();
  expect(seen).toEqual(method === 'json-over-time' ? [{ id: 'a' }] : []);
  source.enqueue(Buffer.from('{"id":"b"}]'));
  source.close();
  await done;
  expect(seen).toEqual([{ id: 'a' }, { id: 'b' }]);
});

test.each(methods)('%s measures a split UTF-8 file and rejects wrong IDs and counts', async (method) => {
  const fixture = await writeFixture(join(directory, method + '.json'), 2048, events);
  const trial = { fixture, method, chunkSize: 13, rate: 'unlimited' } as const;
  const result = await measure(trial);
  expect(result.firstMs).toBeGreaterThan(0);
  expect(result.firstMs < result.lastByteMs).toBe(method === 'json-over-time');
  expect(result.tailMs).toBeCloseTo(result.totalMs - result.lastByteMs);
  expect(result.peakMiB).toBeGreaterThan(0);
  await expect(measure({ ...trial, fixture: { ...fixture, ids: ['b', 'a'] } })).rejects.toThrow('Unexpected event');
  await expect(measure({ ...trial, fixture: { ...fixture, count: fixture.count + 1 } })).rejects.toThrow('events');
});
