import { EACH, fromFetch } from './index.js';

fromFetch(fetch('https://raw.githubusercontent.com/json-iterator/test-data/master/large-file.json'), [EACH]).then(
  async (stream) => {
    const reader = stream.getReader();
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      console.log(value);
    }
  },
);
