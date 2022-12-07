import { largeFile } from './lib/large-file.js';
import { jsonOverTime } from '../index.js';

const parser = jsonOverTime(() => {
  /**/
});

for (let index = 0; index < 10; index++) {
  parser.onChunk(largeFile.bytes);
  parser.onDone();
}
