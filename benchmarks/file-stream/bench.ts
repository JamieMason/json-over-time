import { constants } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { prepareEvents, writeFixture } from './fixture.js';
import { methods, supported, type Method, type Sample, type Trial } from './measure.js';

const { values } = parseArgs({
  options: {
    sizes: { type: 'string', default: '10,100' },
    rates: { type: 'string', default: 'unlimited,25' },
    'chunk-size': { type: 'string', default: '65536' },
    runs: { type: 'string', default: '3' },
    reverse: { type: 'boolean', default: false },
    json: { type: 'boolean' },
    help: { type: 'boolean' },
  },
});

if (values.help) {
  console.log(`pnpm run bench:files
  --sizes 10,100          File sizes in decimal MB
  --rates unlimited,25    Read at full speed or specify a target in MB/s
  --chunk-size 65536      Bytes per file read
  --runs 3                Odd number of measurements per method
  --reverse               Start with json-over-time
  --json                  Print medians and raw samples as JSON`);
  process.exit(0);
}

function positiveInteger(input: string, name: string) {
  const n = Number(input);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`Expected a positive integer for ${name}`);
  return n;
}

const sizes = values.sizes.split(',').map((s) => positiveInteger(s, 'size in MB'));
const rates = values.rates
  .split(',')
  .map((s) => (s.trim() === 'unlimited' ? 'unlimited' : positiveInteger(s, 'rate in MB/s')));
const chunkSize = positiveInteger(values['chunk-size'], 'chunk size');
const runs = positiveInteger(values.runs, 'runs');
if (runs % 2 === 0) throw new Error('Expected an odd number of runs');
if (sizes.some((mb) => !Number.isSafeInteger(mb * 1_000_000))) throw new Error('File size exceeds the safe byte range');

const worker = fileURLToPath(new URL('worker.js', import.meta.url));

function onSignal(signal: NodeJS.Signals) {
  if (signal === 'SIGINT') process.exit(130);
  if (signal === 'SIGTERM') process.exit(143);
}

function run(trial: Trial): Sample {
  const child = spawnSync(process.execPath, [worker], { input: JSON.stringify(trial), encoding: 'utf8' });
  if (child.error) throw child.error;
  if (child.signal) onSignal(child.signal);
  if (child.status !== 0) throw new Error(`${trial.method} failed. ${child.stderr || child.signal}`);
  return JSON.parse(child.stdout);
}

function medians(samples: Sample[]): Sample {
  const median = (key: keyof Sample) => samples.map((s) => s[key]).sort((a, b) => a - b)[samples.length >> 1]!;
  return {
    firstMs: median('firstMs'),
    lastByteMs: median('lastByteMs'),
    totalMs: median('totalMs'),
    tailMs: median('tailMs'),
    peakMiB: median('peakMiB'),
  };
}

const seed = new URL('../../../fixtures/large-file.json', import.meta.url);
const events = prepareEvents(JSON.parse(readFileSync(seed, 'utf8')));
const directory = mkdtempSync(join(tmpdir(), 'json-over-time-'));
// A cancelled run may have a gigabyte on disk. Make normal exits, errors and
// terminal interrupts all use the same synchronous cleanup.
process.once('exit', () => rmSync(directory, { recursive: true, force: true }));
process.once('SIGINT', onSignal);
process.once('SIGTERM', onSignal);
const results = [];
console.error(`${process.version} ${process.arch}, ${chunkSize}-byte chunks, ${runs} runs per case`);
for (const sizeMB of sizes) {
  const file = join(directory, 'events.json');
  const fixture = await writeFixture(file, sizeMB * 1_000_000, events);
  for (const rate of rates) {
    console.error(`${sizeMB} MB, ${rate === 'unlimited' ? rate : rate + ' MB/s'}`);
    const samples = new Map<Method, Sample[]>(methods.map((method) => [method, []]));
    const order = values.reverse ? methods.toReversed() : [...methods];
    for (let i = 0; i < runs; i++) {
      for (const method of order) {
        if (supported(method, fixture.codeUnits)) samples.get(method)!.push(run({ fixture, method, rate, chunkSize }));
      }
      order.reverse();
    }
    for (const [method, timings] of samples) {
      const info = { sizeMB, rate, method, events: fixture.count, codeUnits: fixture.codeUnits };
      if (!timings.length) {
        const skipped = `Exceeds Node's string limit of ${constants.MAX_STRING_LENGTH} UTF-16 code units`;
        results.push({ ...info, skipped });
      } else {
        results.push({ ...info, median: medians(timings), samples: timings });
      }
    }
  }
}
if (values.json) {
  const report = { node: process.version, arch: process.arch, runs, chunkSize, reverse: values.reverse, results };
  console.log(JSON.stringify(report, null, 2));
} else {
  const widths = [6, 9, 15, 8, 10, 12, 10, 9, 9];
  const line = (...cells: (string | number)[]) =>
    console.log(cells.map((cell, i) => String(cell).padStart(widths[i]!)).join('  '));
  line('MB', 'Rate MB/s', 'Method', 'Events', 'First ms', 'Last byte ms', 'Total ms', 'Tail ms', 'Peak MiB');
  for (const result of results) {
    const label = [result.sizeMB, result.rate, result.method, result.events];
    if ('skipped' in result) line(...label, 'Skipped. ' + result.skipped);
    else line(...label, ...Object.values(result.median).map((n) => n.toFixed(2)));
  }
}
