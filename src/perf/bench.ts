import Benchmark from 'benchmark';
import type { Event, Suite } from 'benchmark';
import { largeFile } from './lib/large-file.js';
import { jsonOverTime } from '../index.js';

new Benchmark.Suite()
  .add('JsonOverTime', function () {
    const parser = jsonOverTime(() => {});
    parser.onChunk(largeFile.bytes);
    parser.onDone();
  })
  .add('JSON#parse (native)', function () {
    JSON.parse(largeFile.json);
  })
  .on('cycle', function (event: Event) {
    console.log(String(event.target));
  })
  .on('complete', function (this: Suite) {
    console.log('Fastest is ' + this.filter('fastest').map('name'));
  })
  .run({ async: true });
