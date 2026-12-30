import { constants } from 'node:buffer';
import { createReadStream } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { EACH, valueBatchesFromStream } from '../../src/index.js';
import type { Fixture } from './fixture.js';

export const methods = ['response.json()', 'json-over-time'] as const;
export type Method = (typeof methods)[number];
export type Rate = number | 'unlimited';
export interface Trial {
  fixture: Fixture;
  method: Method;
  rate: Rate;
  chunkSize: number;
}

export function supported(method: Method, codeUnits: number) {
  return method === 'json-over-time' || codeUnits <= constants.MAX_STRING_LENGTH;
}

// Use an absolute delivery schedule. Time spent reading or parsing a chunk
// counts towards the next deadline. A slow consumer can still apply backpressure.
export function delayMs(bytes: number, rate: Rate, elapsed: number) {
  return rate === 'unlimited' ? 0 : Math.max(0, Math.ceil(bytes / (rate * 1000) - elapsed));
}

export async function consume(response: Response, method: Method, accept: (rows: unknown[]) => void) {
  if (method === 'response.json()') {
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error('Expected an array of events');
    accept(rows);
  } else {
    for await (const rows of valueBatchesFromStream(response.body!, [EACH])) accept(rows);
  }
}

export async function measure({ fixture, method, rate, chunkSize }: Trial) {
  let sent = 0;
  let count = 0;
  let first = 0;
  let lastByte = 0;

  const start = performance.now();
  const file = createReadStream(fixture.file, { highWaterMark: Math.min(chunkSize, fixture.bytes) });
  const chunks = file[Symbol.asyncIterator]();
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(output) {
        const next = await chunks.next();
        if (next.done) {
          if (sent !== fixture.bytes) throw new Error(`Expected ${fixture.bytes} bytes, read ${sent}`);
          output.close();
          return;
        }
        const chunk: Buffer = next.value;
        // The file stream's highWaterMark is a buffering threshold. Verify
        // that both readers actually get the requested chunk boundaries.
        if (chunk.byteLength !== Math.min(chunkSize, fixture.bytes - sent)) {
          file.destroy();
          throw new Error(`Unexpected chunk of ${chunk.byteLength} bytes at offset ${sent}`);
        }
        sent += chunk.byteLength;
        const delay = delayMs(sent, rate, performance.now() - start);
        if (delay) await wait(delay);
        // The file's 'end' event can occur before a paced chunk reaches the consumer.
        if (sent === fixture.bytes) lastByte = performance.now();
        output.enqueue(chunk);
      },
      cancel() {
        file.destroy();
      },
    },
    { highWaterMark: 0 },
  );
  const response = new Response(body);
  await consume(response, method, (rows) => {
    if (count === 0 && rows.length) first = performance.now();
    for (const row of rows) {
      if ((row as { id: string }).id !== fixture.ids[count % fixture.ids.length]) {
        throw new Error(`Unexpected event at index ${count}`);
      }
      count++;
    }
  });
  const end = performance.now();
  if (!lastByte || !first || count !== fixture.count) {
    throw new Error(`Expected ${fixture.count} events and the complete input, received ${count} events`);
  }
  return {
    firstMs: first - start,
    lastByteMs: lastByte - start,
    totalMs: end - start,
    tailMs: end - lastByte,
    peakMiB: process.resourceUsage().maxRSS / 1024,
  };
}

export type Sample = Awaited<ReturnType<typeof measure>>;

export function medians(samples: Sample[]): Sample {
  const median = (key: keyof Sample) => samples.map((s) => s[key]).sort((a, b) => a - b)[samples.length >> 1]!;
  return {
    firstMs: median('firstMs'),
    lastByteMs: median('lastByteMs'),
    totalMs: median('totalMs'),
    tailMs: median('tailMs'),
    peakMiB: median('peakMiB'),
  };
}
