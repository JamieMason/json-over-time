import { median, type Measurement, type Workload } from '../src/perf/lib/workloads.js';
import { medians, type Method, type Rate, type Sample } from './file-stream/measure.js';

export interface ParserPass {
  mbPerSecond: number;
  results: (Workload & Measurement)[];
}

interface FileCase {
  sizeMB: number;
  rate: Rate;
  method: Method;
  events: number;
  codeUnits: number;
}

export interface FilePass {
  runs: number;
  results: (FileCase & ({ samples: Sample[] } | { skipped: string }))[];
}

// Give each pass the same weight, even if the machine was busier during one.
export function summariseParser(passes: ParserPass[]) {
  const scores = passes.map((pass) => pass.mbPerSecond);
  const results = passes[0]!.results.map(({ name, fixture, field, chunkSize }) => {
    const cases = passes.map((pass) => {
      const result = pass.results.find((r) => r.name === name);
      if (!result) throw new Error(`Missing workload ${name}`);
      return result;
    });
    return {
      name,
      fixture,
      field,
      chunkSize,
      mbPerSecond: median(cases.map((c) => c.mbPerSecond)),
      ms: median(cases.map((c) => c.ms)),
      firstMs: median(cases.map((c) => c.firstMs)),
      peakMiB: median(cases.map((c) => c.peakMiB)),
    };
  });
  return { scores, mbPerSecond: median(scores), results };
}

// Each file read has its own process. Pool the individual measurements so
// each column is the median of nine reads, including the per-read tail.
export function summariseFiles(passes: FilePass[]) {
  return passes[0]!.results.map((first) => {
    const { sizeMB, rate, method, events, codeUnits } = first;
    const info = { sizeMB, rate, method, events, codeUnits };
    const skipped = 'skipped' in first;
    const samples: Sample[] = [];
    for (const pass of passes) {
      const row = pass.results.find((r) => r.sizeMB === sizeMB && r.rate === rate && r.method === method);
      if (!row || row.events !== events || row.codeUnits !== codeUnits || Object.hasOwn(row, 'skipped') !== skipped)
        throw new Error(`Inconsistent file results for ${sizeMB} MB at ${rate} using ${method}`);
      if ('samples' in row) {
        if (row.samples.length !== pass.runs) throw new Error(`Missing samples for ${method}`);
        samples.push(...row.samples);
      }
    }
    if (skipped) return { ...info, skipped: first.skipped };
    return { ...info, median: medians(samples) };
  });
}

export function tables(parser: ReturnType<typeof summariseParser>, files: ReturnType<typeof summariseFiles>) {
  const lines = [
    '## Parser throughput',
    '',
    `Median throughput across passes was ${parser.mbPerSecond.toFixed(1)} MB/s. Each pass uses the geometric mean across workloads.`,
    '',
    '| Workload | Fixture | Select | Chunk bytes | MB/s | Total ms | First ms | Peak MiB |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const r of parser.results) {
    const label = `| ${r.name} | ${r.fixture} | ${r.field ?? 'item'} | ${r.chunkSize} |`;
    lines.push(
      `${label} ${r.mbPerSecond.toFixed(1)} | ${r.ms.toFixed(2)} | ${r.firstMs.toFixed(3)} | ${r.peakMiB.toFixed(1)} |`,
    );
  }
  lines.push(
    '',
    '## File streaming',
    '',
    '| MB | Rate MB/s | Method | First ms | Last byte ms | Total ms | Tail ms | Peak MiB |',
    '| ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: |',
  );
  const reasons = new Set<string>();
  for (const r of files) {
    const label = `| ${r.sizeMB} | ${r.rate} | ${r.method} |`;
    if ('skipped' in r) {
      lines.push(`${label} Skipped | | | | |`);
      reasons.add(`${r.method} skipped for ${r.sizeMB} MB. ${r.skipped}.`);
    } else {
      const m = r.median;
      const values = [m.firstMs, m.lastByteMs, m.totalMs, m.tailMs, m.peakMiB];
      lines.push(`${label} ${values.map((n) => n.toFixed(2)).join(' | ')} |`);
    }
  }
  return [...lines, '', ...reasons].join('\n').trimEnd() + '\n';
}
