// pnpm run bench [--list | --verify] [--runs 11] [--reverse] [--json]
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { geometricMean, workloads, type Measurement, type Workload } from './lib/workloads.js';

const { values } = parseArgs({
  options: {
    list: { type: 'boolean' },
    verify: { type: 'boolean' },
    runs: { type: 'string', default: '11' },
    reverse: { type: 'boolean', default: false },
    json: { type: 'boolean' },
  },
});
const runs = Number(values.runs);
if (!Number.isSafeInteger(runs) || runs < 1 || runs % 2 === 0)
  throw new Error('Expected a positive odd number of runs');
if (values.list && values.verify) throw new Error('Choose either --list or --verify');

if (values.list) {
  for (const w of workloads) console.log(w.name.padEnd(9), w.fixture, w.field ?? 'rows', w.chunkSize, 'bytes');
} else {
  await benchmark();
}

async function benchmark() {
  const worker = fileURLToPath(new URL('bench-worker.js', import.meta.url));
  const { getSelectionFixture } = await import('./lib/fixtures.js');
  const results: (Workload & Measurement)[] = [];
  console.error(`${process.version} ${process.arch}, ${workloads.length} workloads`);
  console.error(values.verify ? 'Checking values and paths without timing' : `3 warmups, ${runs} timed runs per case`);
  for (const workload of values.reverse ? workloads.toReversed() : workloads) {
    const { name, fixture } = workload;
    const { bytes } = getSelectionFixture(fixture);
    console.error(name, fixture);
    const child = spawnSync(
      process.execPath,
      ['--expose-gc', worker, name, String(bytes.length), values.verify ? '0' : String(runs)],
      { input: bytes, encoding: 'utf8' },
    );
    if (child.error) throw child.error;
    if (child.status !== 0) throw new Error(`${name} failed. ${child.stderr || child.signal}`);
    if (!values.verify) results.push({ ...workload, ...JSON.parse(child.stdout) });
  }
  if (values.verify) {
    console.log(`Verified values, paths and order for ${workloads.length} workloads`);
    return;
  }

  if (values.reverse) results.reverse();
  const mbPerSecond = geometricMean(results.map((result) => result.mbPerSecond));
  if (values.json) {
    const report = { node: process.version, arch: process.arch, runs, reverse: values.reverse, mbPerSecond, results };
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  const line = (name: string, ...cells: string[]) =>
    console.log(name.padEnd(10), cells.map((x) => x.padStart(10)).join(' '));
  line('Workload', 'MB/s', 'Total ms', 'First ms', 'Peak MiB');
  for (const r of results) {
    line(r.name, r.mbPerSecond.toFixed(1), r.ms.toFixed(2), r.firstMs.toFixed(3), r.peakMiB.toFixed(1));
  }
  console.log(`Geometric mean ${mbPerSecond.toFixed(1)} MB/s`);
}
