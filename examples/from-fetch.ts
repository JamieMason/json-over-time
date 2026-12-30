// pnpm run example:fetch
import { fromFetch } from '../src/index.js';

const url = 'https://raw.githubusercontent.com/json-iterator/test-data/master/large-file.json';
const events = await fromFetch(fetch(url), ['*']);
for await (const [event, path] of events) console.log(path, event);
