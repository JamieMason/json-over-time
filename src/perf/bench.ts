// pnpm run bench [--list | --verify] [--runs 7] [--reverse] [--json]
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { summarise, workloads, type Measurement } from './lib/comparison.js';
import { prepareVersions, type Version } from './lib/versions.js';

const { values } = parseArgs({
  options: {
    list: { type: 'boolean' },
    verify: { type: 'boolean' },
    runs: { type: 'string', default: '7' },
    reverse: { type: 'boolean', default: false },
    json: { type: 'boolean' },
  },
});
const runs = Number(values.runs);
if (!Number.isSafeInteger(runs) || runs < 1 || runs % 2 === 0)
  throw new Error('Expected a positive odd number of runs');
if (values.list && values.verify) throw new Error('Choose either --list or --verify');

const worker = fileURLToPath(new URL('bench-worker.js', import.meta.url));
const directory = mkdtempSync(join(import.meta.dirname, '.bench-'));
try {
  const { versions, missing } = prepareVersions(directory);
  if (missing.length) {
    console.error(`Missing Git history for ${missing.join(', ')}. Use a full clone to compare all versions.`);
    process.exitCode = 1;
  }
  const ids = versions.flatMap((v) => v.ids).filter((id) => id.startsWith('v'));
  console.error(`${process.version} ${process.arch}, ${ids.length} numbered versions, ${workloads.length} workloads`);
  if (values.list) {
    for (const v of versions) console.log(v.ids.join('/').padEnd(15), v.kind);
    for (const w of workloads) console.log(w.name.padEnd(9), w.fixture, w.field ?? 'rows', w.chunkSize, 'bytes');
  } else {
    await compare(versions, missing);
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}

async function compare(versions: Version[], missing: string[]) {
  const { getSelectionFixture } = await import('./lib/fixtures.js');
  const results = new Map<Version, Measurement[]>(versions.map((v) => [v, []]));
  const failures: string[] = [];
  const files = new Set<string>();
  const order = values.reverse ? versions.toReversed() : [...versions];
  console.error(values.verify ? 'Checking values and paths without timing' : `3 warmups, ${runs} timed runs per case`);
  for (const w of workloads) {
    const file = join(directory, w.fixture + '.json');
    if (!files.has(file)) {
      writeFileSync(file, getSelectionFixture(w.fixture).bytes);
      files.add(file);
    }
    console.error(`${w.name}  ${w.fixture}  ${w.field ?? 'rows'}  ${w.chunkSize} bytes per chunk`);
    for (const version of order) {
      const args = [worker, JSON.stringify(version), JSON.stringify(w), file, values.verify ? '0' : String(runs)];
      const child = spawnSync(process.execPath, ['--expose-gc', ...args], { encoding: 'utf8' });
      if (child.error) throw child.error;
      if (child.status !== 0) {
        const failure = version.ids.join('/') + ' ' + w.name;
        failures.push(failure);
        console.error(failure, child.stderr || child.signal);
        process.exitCode = 1;
      } else if (!values.verify) {
        results.get(version)!.push(JSON.parse(child.stdout));
      }
    }
    // Avoid always running the same implementations last on a busy machine.
    order.reverse();
  }
  if (values.verify) {
    const total = versions.length * workloads.length;
    console.log(`${total - failures.length}/${total} checks passed for the available parsers and native reference`);
    return;
  }

  const { ranking, reference } = summarise(results);
  if (values.json) {
    const run = { node: process.version, arch: process.arch, runs, reverse: values.reverse, workloads };
    console.log(JSON.stringify({ ...run, missing, failures, ranking, reference }, null, 2));
    return;
  }
  if (missing.length || failures.length) console.log('Incomplete comparison. Only successful parsers are ranked.');
  console.log('Median ms per document. Ranked by geometric mean MB/s. First and peak are maxima across workloads.');
  const line = (label: string, cells: string[]) =>
    console.log(label.padEnd(13), cells.map((x) => x.padStart(8)).join(' '));
  line('version', ['MB/s', ...workloads.map((w) => w.name), 'first ms', 'peak MiB']);
  function print(row: (typeof ranking)[number]) {
    line(row.ids.join('/'), [
      row.mbPerSecond.toFixed(1),
      ...workloads.map((w) => row.timings[w.name]!.ms.toFixed(2)),
      row.firstMs.toFixed(3),
      row.peakMiB.toFixed(1),
    ]);
  }
  for (const row of ranking) print(row);
  if (reference) {
    console.log('Whole-document JSON.parse reference (unranked)');
    print(reference);
  }
}
