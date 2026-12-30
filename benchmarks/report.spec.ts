import { expect, test } from 'vitest';
import { summariseFiles, summariseParser, tables, type FilePass, type ParserPass } from './report.js';

function parserPass(speed: number): ParserPass {
  const result = (name: string, mbPerSecond: number) => ({
    name,
    mbPerSecond,
    fixture: 'data',
    chunkSize: 256,
    ms: 2,
    firstMs: 0.5,
    peakMiB: 60,
    samplesMs: [2],
  });
  return { mbPerSecond: speed, results: [result('events', speed * 2), result('id', speed / 2)] };
}

test('summarises each workload by name and takes the median of pass scores', () => {
  const middle = parserPass(300);
  middle.results.reverse();
  const report = summariseParser([parserPass(90), middle, parserPass(100)]);
  expect(report.scores).toEqual([90, 300, 100]);
  expect(report.mbPerSecond).toBe(100);
  expect(report.results.map((r) => [r.name, r.mbPerSecond])).toEqual([
    ['events', 200],
    ['id', 50],
  ]);
  middle.results.pop();
  expect(() => summariseParser([parserPass(10), middle, parserPass(100)])).toThrow('Missing workload');
});

function filePass(times: number[]): FilePass {
  const info = { sizeMB: 1000, rate: 25, events: 3, codeUnits: 999_000_000 };
  const samples = times.map((totalMs) => ({ totalMs, firstMs: 1, lastByteMs: totalMs - 1, tailMs: 1, peakMiB: 70 }));
  return {
    runs: times.length,
    results: [
      { ...info, method: 'response.json()', skipped: 'Exceeds string limit' },
      { ...info, method: 'json-over-time', samples },
    ],
  };
}

test('pools the nine file reads and reports skipped cases separately', () => {
  const middle = filePass([4, 5, 6]);
  middle.results.reverse();
  const files = summariseFiles([filePass([2, 3, 10]), middle, filePass([7, 8, 9])]);
  // The median of the three pass medians would be 5.
  expect(files[1]).toMatchObject({ median: { totalMs: 6, tailMs: 1 } });
  expect(files[0]).not.toHaveProperty('median');
  const markdown = tables(summariseParser([parserPass(100)]), files);
  expect(markdown).toContain('response.json() | Skipped');
  expect(markdown).toContain('Exceeds string limit');
  expect(markdown).toContain('json-over-time | 1.00 | 5.00 | 6.00 | 1.00 | 70.00');
});

test('a missing file measurement fails the suite', () => {
  const pass = filePass([2, 3, 4]);
  expect(() => summariseFiles([{ ...pass, runs: 5 }])).toThrow('Missing samples');
  expect(() => summariseFiles([pass, { ...pass, results: [] }, pass])).toThrow('Inconsistent file results');
});
