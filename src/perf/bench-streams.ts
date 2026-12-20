// Usage: pnpm run bench:streams [chunk bytes] [odd number of timed runs] [--coalesce] [--burst N] [--windows bytes] [--reverse]
import { spawnSync } from 'node:child_process';
import { readSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  EACH,
  batchesFromFetch,
  fromFetch,
  valuesFromFetch,
  valueBatchesFromFetch,
  selectJson,
  selectValues,
  type Selector,
} from '../index.js';
import { windowLimit } from '../select.js';

const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    coalesce: { type: 'boolean' },
    burst: { type: 'string' },
    windows: { type: 'string' },
    reverse: { type: 'boolean' },
  },
});
const [sizeArg, runsArg, fixture, field, label, lengthArg, countArg] = positionals;
const burst = Number(flags.burst ?? 1);
if (!Number.isSafeInteger(burst) || burst < 1) throw new Error('Expected a positive burst size');
const mode = label?.split('+')[0];
const maxWindowBytes = flags.windows === undefined ? undefined : windowLimit(Number(flags.windows));
const options = {
  coalesce: label?.endsWith('+coalesce'),
  adaptiveWindows: !label?.includes('+fixed'),
  maxWindowBytes,
};
const chunkSize = Number(sizeArg ?? 65536);
const runs = Number(runsArg ?? 7);
if (!Number.isSafeInteger(chunkSize) || chunkSize < 1 || !Number.isSafeInteger(runs) || runs < 1 || !(runs % 2))
  throw new Error('Expected a positive chunk size and an odd number of runs');

if (!fixture) {
  // Generate fixtures and count expected matches outside the measured processes.
  const { fixtures } = await import('./lib/fixtures.js');
  console.log(`${process.version} ${process.arch}, ${chunkSize}-byte chunks, ${runs} timed runs per process`);
  if (maxWindowBytes) console.log(`Fixed and adaptive streams, ${maxWindowBytes}-byte ceiling`);
  if (flags.burst) console.log(`Chunks per event loop turn: ${burst}`);
  console.log(
    'fixture\tselection\tdelivery\tmatches\tdeliveries\tmedian ms\tmin ms\tmax ms\tMB/s\tfirst ms\tstart RSS MiB\tpeak RSS MiB',
  );
  const modes = deliveryModes();
  if (flags.reverse) modes.reverse();
  for (const { name, bytes, json } of fixturesForRun(fixtures)) {
    const count = JSON.parse(json).length;
    for (const selection of name === 'string-heavy' ? ['rows', 'actor'] : ['rows']) {
      for (const delivery of modes) {
        const child = spawnSync(
          process.execPath,
          [
            '--expose-gc',
            fileURLToPath(import.meta.url),
            String(chunkSize),
            String(runs),
            name,
            selection,
            delivery,
            String(bytes.length),
            String(count),
            ...(maxWindowBytes ? ['--windows', String(maxWindowBytes)] : []),
            ...(flags.burst ? ['--burst', flags.burst] : []),
          ],
          { input: bytes, stdio: ['pipe', 'inherit', 'inherit'] },
        );
        if (child.error) throw child.error;
        if (child.status !== 0) throw new Error(`Benchmark failed for ${name} ${selection} ${delivery}`);
      }
    }
  }
} else {
  // Read exactly one input buffer. Extra copies would raise the RSS high-water mark.
  const bytes = Buffer.allocUnsafe(Number(lengthArg));
  let offset = 0;
  while (offset < bytes.length) {
    const n = readSync(0, bytes, offset, bytes.length - offset, null);
    if (!n) throw new Error('Truncated benchmark input');
    offset += n;
  }
  await measure(bytes);
}

function deliveryModes() {
  if (maxWindowBytes) {
    const suffix = flags.coalesce ? '+coalesce' : '';
    return ['events', 'value-batches'].flatMap((mode) => [mode + '+fixed' + suffix, mode + '+adaptive' + suffix]);
  }
  const streams = ['events', 'values', 'batches', 'value-batches'];
  return flags.coalesce
    ? streams.flatMap((name) => [name, name + '+coalesce'])
    : ['callback', 'value-callback', ...streams];
}

function* fixturesForRun(fixtures: import('./lib/fixtures.js').Fixture[]) {
  yield* fixtures;
  if (!maxWindowBytes) return;
  // Exercise both ends of the distribution without retaining each synthetic
  // document for the entire sweep.
  const digits = '[' + '0,'.repeat(299_999) + '0]';
  yield { name: 'digits', json: digits, bytes: new TextEncoder().encode(digits) };
  for (const length of [16384, 90000]) {
    const data = 'x'.repeat(length);
    const json = JSON.stringify(Array.from({ length: Math.ceil(16_000_000 / length) }, (_, id) => ({ id, data })));
    yield { name: 'records-' + length, json, bytes: new TextEncoder().encode(json) };
  }
}

function response(bytes: Uint8Array): Promise<Response> {
  let offset = 0;
  function enqueue(controller: ReadableStreamDefaultController<Uint8Array>) {
    for (let i = 0; i < burst && offset < bytes.length; i++) {
      controller.enqueue(bytes.subarray(offset, offset + chunkSize));
      offset += chunkSize;
    }
    if (offset >= bytes.length) controller.close();
  }
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (flags.burst) return setImmediate().then(() => enqueue(controller));
        return enqueue(controller);
      },
    },
    { highWaterMark: 0 },
  );
  return Promise.resolve(new Response(body));
}

async function run(bytes: Uint8Array, selector: Selector) {
  let matches = 0;
  let deliveries = 0;
  let first = 0;
  const start = performance.now();
  if (mode === 'callback' || mode === 'value-callback') {
    const select = mode === 'callback' ? selectJson : selectValues;
    const parser = select(selector, () => {
      if (++matches === 1) first = performance.now() - start;
    });
    for (let i = 0; i < bytes.length; i += chunkSize) parser.onChunk(bytes.subarray(i, i + chunkSize));
    parser.onDone();
    deliveries = matches;
  } else if (mode === 'batches' || mode === 'value-batches') {
    const fetchBatches = mode === 'batches' ? batchesFromFetch : valueBatchesFromFetch;
    const batches = await fetchBatches(response(bytes), selector, options);
    for await (const batch of batches) {
      deliveries++;
      for (const _event of batch) {
        if (++matches === 1) first = performance.now() - start;
      }
    }
  } else {
    const fetchItems = mode === 'events' ? fromFetch : valuesFromFetch;
    const events = await fetchItems(response(bytes), selector, options);
    for await (const _event of events) {
      if (++matches === 1) first = performance.now() - start;
      deliveries++;
    }
  }
  const elapsed = performance.now() - start;
  if (matches !== Number(countArg)) throw new Error(`Expected ${countArg} matches, got ${matches}`);
  return { elapsed, first, matches, deliveries };
}

function median(samples: number[]): number {
  return samples.sort((a, b) => a - b)[samples.length >> 1]!;
}

async function measure(bytes: Uint8Array) {
  const selector: Selector = field === 'rows' ? [EACH] : [EACH, field!];
  // Initialize Node's lazy Web APIs in every process before measuring memory.
  await new Response('').text();
  globalThis.gc!();
  const rss = process.memoryUsage.rss();
  const { matches, deliveries } = await run(bytes, selector);
  const peak = process.resourceUsage().maxRSS;
  for (let i = 0; i < 2; i++) await run(bytes, selector);
  globalThis.gc!();
  const elapsed: number[] = [];
  const first: number[] = [];
  for (let i = 0; i < runs; i++) {
    const result = await run(bytes, selector);
    elapsed.push(result.elapsed);
    first.push(result.first);
  }
  const ms = median(elapsed);
  console.log(
    [
      fixture,
      field,
      label,
      matches,
      deliveries,
      ms.toFixed(2),
      elapsed[0]!.toFixed(2),
      elapsed.at(-1)!.toFixed(2),
      (bytes.length / ms / 1000).toFixed(1),
      median(first).toFixed(3),
      (rss / 1024 ** 2).toFixed(1),
      (peak / 1024).toFixed(1),
    ].join('\t'),
  );
}
