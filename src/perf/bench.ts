import Benchmark from 'benchmark';
import type { Event, Suite } from 'benchmark';
import { largeFile } from './lib/large-file.js';
import { ATTEMPTS } from '../attempts/registry.js';

const suite = new Benchmark.Suite();
for (const a of ATTEMPTS) {
  suite.add(`[${a.id}] ${a.name}`, () => {
    const p = a.factory(() => {});
    p.onChunk(largeFile.bytes);
    p.onDone();
  });
}
suite.add('JSON#parse (native)', () => {
  JSON.parse(largeFile.json);
});
suite
  .on('cycle', (e: Event) => console.log(String(e.target)))
  .on('complete', function (this: Suite) {
    console.log('Fastest:', this.filter('fastest').map('name'));
  })
  .run({ async: true });
