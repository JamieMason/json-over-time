// pnpm run bench:suite [--quick]
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { summariseFiles, summariseParser, tables, type FilePass, type ParserPass } from './report.js';

const {
  values: { quick, help },
} = parseArgs({
  options: { quick: { type: 'boolean' }, help: { type: 'boolean' } },
});
if (help) {
  console.log(`pnpm run bench:suite
  Three passes over ten parser workloads and 10, 100, 500 and 1000 MB files.
  Reads run at full speed, 25 MB/s and 100 MB/s. Allow about 20 minutes.
  --quick   One shorter pass with a 10 MB file and two read rates.`);
  process.exit(0);
}

const passes = quick ? 1 : 3;
const parserRuns = quick ? 3 : 11;
const fileRuns = quick ? 1 : 3;
const sizes = quick ? '10' : '10,100,500,1000';
const rates = quick ? 'unlimited,25' : 'unlimited,25,100';
const start = new Date().toISOString();
const environment = { start, node: process.version, arch: process.arch, cpu: cpus()[0]?.model };
mkdirSync('logs', { recursive: true });
const directory = mkdtempSync(join('logs', `bench-${start.slice(0, 10)}-`));
console.error(`Saving results in ${directory}`);

function run(script: string, name: string, pass: number, args: string[]) {
  const file = fileURLToPath(new URL(script, import.meta.url));
  const order = pass % 2 === 0 ? ['--reverse'] : [];
  const output = execFileSync(process.execPath, [file, '--json', ...args, ...order], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  writeFileSync(join(directory, `${name}-${pass}.json`), output);
  return JSON.parse(output);
}

const parserPasses: ParserPass[] = [];
const filePasses: FilePass[] = [];
for (let pass = 1; pass <= passes; pass++) {
  console.error(`Pass ${pass} of ${passes}`);
  const parser: ParserPass = run('../perf/bench.js', 'parser', pass, ['--runs', String(parserRuns)]);
  console.error(`Geometric mean ${parser.mbPerSecond.toFixed(1)} MB/s`);
  parserPasses.push(parser);
  filePasses.push(
    run('file-stream/bench.js', 'files', pass, [
      '--sizes',
      sizes,
      '--rates',
      rates,
      '--chunk-size',
      '65536',
      '--runs',
      String(fileRuns),
    ]),
  );
}

const parser = summariseParser(parserPasses);
const files = summariseFiles(filePasses);
const summary = { ...environment, passes, parserRuns, fileRuns, parser, files };
writeFileSync(join(directory, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
const report = [
  `# Benchmarks for ${start.slice(0, 10)}`,
  `Node ${environment.node} (${environment.arch}), ${environment.cpu}.`,
  quick
    ? 'Quick check with three runs per workload and one read per file case.'
    : `Each of ${passes} passes measured ${parserRuns} runs per workload and ${fileRuns} reads per file case.`,
  tables(parser, files),
].join('\n\n');
writeFileSync(join(directory, 'summary.md'), report);
process.stdout.write(report);
console.error(`Saved results in ${directory}`);
