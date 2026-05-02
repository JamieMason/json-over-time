import Benchmark from 'benchmark';
import type { Event, Suite } from 'benchmark';
import type { JsonValue } from 'type-fest';
import { largeFile } from './lib/large-file.js';
import { ATTEMPTS } from '../attempts/registry.js';

// Hoisted listeners with stable identities — separate cases per declared
// arity so we can see whether arity-aware attempts (e.g. v10) win on 0-arg
// listeners without regressing 2-arg listeners.
const noopNoPath = () => {};
const noopWithPath = (_v: JsonValue, _p: string) => {};

const suite = new Benchmark.Suite();
for (const a of ATTEMPTS) {
  suite.add(`[${a.id}] ${a.name} · 0-arg`, () => {
    const p = a.factory(noopNoPath);
    p.onChunk(largeFile.bytes);
    p.onDone();
  });
}
for (const a of ATTEMPTS) {
  suite.add(`[${a.id}] ${a.name} · 2-arg`, () => {
    const p = a.factory(noopWithPath);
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
