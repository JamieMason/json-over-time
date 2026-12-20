# json-over-time

Stream values from a UTF-8 JSON document as bytes arrive. For a large array,
select one element at a time so the parser can release each result as you go.

```ts
import { EACH, fromFetch } from 'json-over-time';

const events = await fromFetch(fetch('/events.json'), [EACH, 'actor']);
for await (const [actor, path] of events) {
  console.log(path, actor); // 0.actor, 1.actor, ...
}
```

Pass a `ReadableStream<Uint8Array>` directly to `fromStream(source, selector)`
if you already have the bytes. Both adapters read on demand. Cancelling the
output stream cancels the source. They can queue the events from one 64 KiB
window and hold the current input chunk while the consumer catches up.

## Choosing a selector

| Selector                           | What the listener receives                                                 |
| ---------------------------------- | -------------------------------------------------------------------------- |
| `[EACH]`                           | Every element of a top-level array                                         |
| `['items', EACH]`                  | Each element of the root object's `items` array                            |
| `[EACH, 'actor', 'login']`         | Each event's actor login                                                   |
| `['data.v1', 'items', EACH, EACH]` | Elements of nested arrays under the literal key `data.v1` and then `items` |
| `[]`                               | One complete root value, subject to the match size limit                   |

Strings match literal object keys. `EACH` matches array elements. Missing
properties produce no event. A selected `null` does produce an event. Paths
are dot-separated display strings, so keys containing dots or empty strings
can make them ambiguous. Keep the selector as an array.

Each matching occurrence is delivered in source order, including duplicate
keys. Inside a selected object, ordinary `JSON.parse` semantics apply, including
the last value winning for duplicate keys. When you need several fields per
record, selecting the whole record with `[EACH]` and reading those fields in
your callback is often fastest.

## Feeding chunks directly

Use the synchronous callback API for the lowest overhead.

```ts
import { createReadStream } from 'node:fs';
import { EACH, selectJson } from 'json-over-time';

const parser = selectJson(['items', EACH], (item, path) => {
  console.log(path, item);
});
for await (const bytes of createReadStream('data.json')) {
  parser.onChunk(bytes);
}
parser.onDone();
```

Call `onDone()` once at EOF, even if the final chunk looked complete. It
finishes a root number and checks for incomplete input. A parser can be
reused after a successful `onDone()`. Discard it after an error. A later
syntax error can occur after earlier matches have been delivered.

The optional third argument to `selectJson`, `fromFetch`, or `fromStream`
with a selector limits a single match to 1,048,576 UTF-16 code units of
JSON source by default. Larger matches throw a `RangeError`. Use a deeper
selector or increase the limit for larger records.

The selector scans in 64 KiB windows, using `JSON.parse` on complete values
and on validated batches of array elements. Memory use depends on the window,
nesting depth, selector, largest match and anything your listener retains.

For the original event stream, use `jsonOverTime(listener)` or omit the
selector from either stream adapter. This mode emits descendants before
their parents, builds the full document and uses null-prototype objects.
Use an explicit selector for bounded streaming and strict end-of-input checks.

## Benchmarks

Run `pnpm run bench:select` for the selection benchmarks. To change chunk
size and the number of timed runs, use e.g. `pnpm run bench:select 16384 15`.
Each combination gets its own Node process. The defaults are 65,536-byte
chunks, three warmups, three untimed heap measurements and seven timed runs.

- v19 filters the original all-events parser to the requested paths.
- v20 parses one selected slice at a time.
- v21 is the public selector with validated batching.
- Native decodes the complete UTF-8 input and parses it in one call.

The table reports median, minimum and maximum document time, throughput,
median time to first result and the change in live JS heap after GC just
before the last chunk (or with the complete native result live). Heap deltas
exclude input bytes, external buffers and transient allocations. They can
fluctuate around zero and do not measure peak memory.

`pnpm run bench` still compares the historical all-events implementations.

See [benchmark results and tradeoffs](BENCHMARKS.md) for the first comparison.
