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
output stream cancels the source. The adapters can queue the events from
one input window and hold the current chunk while the consumer catches up.

## Values without paths

When you only need the data, use the values-only APIs. They skip building
path strings and `[value, path]` pairs. All require a selector. The same
selection rules, size limit and error handling apply.

| Delivery                         | With paths          | Values only              |
| -------------------------------- | ------------------- | ------------------------ |
| Synchronous callback             | `selectJson`        | `selectValues`           |
| Response, one match at a time    | `fromFetch`         | `valuesFromFetch`        |
| Byte stream, one match at a time | `fromStream`        | `valuesFromStream`       |
| Batches from a response          | `batchesFromFetch`  | `valueBatchesFromFetch`  |
| Batches from a byte stream       | `batchesFromStream` | `valueBatchesFromStream` |

For example, to process a large array of numbers in batches, iterate over
the values directly.

```ts
import { EACH, valueBatchesFromFetch } from 'json-over-time';

const batches = await valueBatchesFromFetch(fetch('/readings.json'), [EACH]);
let total = 0;
for await (const batch of batches) {
  for (const reading of batch) {
    if (typeof reading === 'number') total += reading;
  }
}
```

Each match remains one value, including `null` and nested arrays.
`selectValues(selector, listener)` calls the listener with exactly one
argument. `selectJson` always supplies the path, regardless of listener arity.

## Receiving batches

When each chunk contains many matches, use `batchesFromFetch` or
`batchesFromStream` to handle several events per asynchronous read.
Both require a selector. Each batch is a fresh, nonempty array of the same
`[value, path]` pairs you would receive from `fromFetch` or `fromStream`.

```ts
import { EACH, batchesFromFetch } from 'json-over-time';

const batches = await batchesFromFetch(fetch('/events.json'), [EACH]);
for await (const batch of batches) {
  for (const [event, path] of batch) {
    console.log(path, event);
  }
}
```

By default the parser delivers completed matches after each input chunk or
window, whichever ends first. It never waits for another chunk to fill a
batch. An incomplete value carries over until it finishes. Batch sizes
depend on the input, so avoid relying on a fixed number of events. If a
window fails to parse, the stream rejects the read and discards that
window's pending batch. Earlier batches may already have been consumed.

## Tuning input windows

Stream adapters start with up to 1 KiB of input so a large first chunk
can produce a result quickly. They then use up to 64 KiB at a time.
When many values fit into a window, the adapter reduces the next window
to limit queued results. It estimates the size from recent matches and
aims for at most 4,096 per window. The actual count can be higher when
the data changes.

Set `maxWindowBytes` to limit how many new input bytes the parser processes
together. It accepts integers from 1 through 1,048,576. Smaller windows can
reduce temporary allocations. Larger windows can help with large records
but often increase peak memory. The source chunk, the current match and
values your application retains can each exceed this limit.

```ts
const stream = await valueBatchesFromFetch(fetch('/events.json'), [EACH], {
  maxWindowBytes: 32 * 1024,
  maxChars: 2_000_000,
});
```

Pass `{ adaptiveWindows: false }` to restore the previous fixed 64 KiB
windows, or combine it with `maxWindowBytes` to set another fixed size.
The synchronous callback APIs always use fixed windows. A smaller window
can deliver earlier batches before a syntax error later in the same chunk.

## Combining small input chunks

For sources that send small chunks in bursts, pass `{ coalesce: true }`
to any fetch or stream adapter. This gives the parser more complete array
elements to pass to `JSON.parse` together.

```ts
import { EACH, valueBatchesFromFetch } from 'json-over-time';

const batches = await valueBatchesFromFetch(fetch('/events.json'), [EACH], {
  coalesce: true,
  maxChars: 2_000_000,
});
```

The first delivery follows the usual rules. After that, the adapter can
combine up to 128 ready chunks within the current window. It allocates a
reusable buffer of `maxWindowBytes` bytes on demand. If the next
read is still pending after one microtask, it parses what it has and saves
that read for later. A chunk larger than half the current window at the
start of a read goes straight to the parser.

Coalescing is off by default. It can change batch boundaries, increase
temporary memory use and leave one source read outstanding while the
consumer is paused. Keep it off for strict read-by-read demand or when
chunks arrive one at a time with gaps.

## Picking several properties

End a selector with `pick(...names)` to receive one object per matching
record. This works with callbacks and all stream adapters. The example
selects two fields from each event in a top-level array.

```ts
import { EACH, pick, fromFetch } from 'json-over-time';

const events = await fromFetch(fetch('/events.json'), [EACH, pick('id', 'actor')]);
for await (const [event, path] of events) {
  console.log(path, event); // '0', { id: '42', actor: { login: 'Ada' } }
}
```

The parser emits the result when the object closes. The path identifies
the original record. Arrays, primitives and `null` at that position are
skipped. Missing properties are omitted, so an object with no requested
fields yields `{}`. A present `null` is preserved. Each name is a literal
own property, including names containing dots. Repeated names in the
request are deduplicated. For duplicate keys in the input, the last
value wins, as it does inside a whole object parsed by `JSON.parse`.

The size limit applies to each requested property's JSON value, including
each occurrence of a duplicate. The parser can skip a much larger sibling.
It holds the picked fields for the current object until delivery. Native
batches can temporarily materialize other fields within a window.

## Choosing a selector

| Selector                              | What the listener receives                                                 |
| ------------------------------------- | -------------------------------------------------------------------------- |
| `[EACH]`                              | Every element of a top-level array                                         |
| `['items', EACH]`                     | Each element of the root object's `items` array                            |
| `[EACH, 'actor', 'login']`            | Each event's actor login                                                   |
| `['items', EACH, pick('id', 'name')]` | One object with the requested fields per object in `items`                 |
| `['data.v1', 'items', EACH, EACH]`    | Elements of nested arrays under the literal key `data.v1` and then `items` |
| `[]`                                  | One complete root value, subject to the match size limit                   |

Strings match literal object keys. `EACH` matches array elements. Missing
properties produce no event. A selected `null` does produce an event. Paths
are dot-separated display strings, so keys containing dots or empty strings
can make them ambiguous. Keep the selector as an array.

A literal key selector delivers each matching occurrence in source order,
including duplicate keys. Inside a selected object, ordinary `JSON.parse`
semantics apply, including the last value winning for duplicate keys.
For compact records where you need most fields, selecting the whole record
with `[EACH]` and reading those fields in your callback can be faster.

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

The optional third argument to `selectJson`, `selectValues` or any stream
adapter with a selector accepts a numeric match size limit or an object
with `maxChars` and `maxWindowBytes`. Stream adapters also accept
`adaptiveWindows` and `coalesce`. Each match can
contain up to 1,048,576 UTF-16 code units of JSON source by default.
Larger matches throw a `RangeError`. Use a deeper selector or increase
the limit for larger records.

The selector scans in windows. It uses `JSON.parse` for complete strings,
containers and batches of array elements. It converts individual numbers,
booleans and `null` after validating their JSON syntax. If an element spans
windows, the parser can include its buffered prefix in the next batch.
Invalid escapes or control characters in a selected string, object or array
may be reported when the value closes. Validation always precedes delivery
of that value.

Memory use depends on the window, nesting depth, selector, largest match
and anything your listener retains.

For the original event stream, use `jsonOverTime(listener)` or omit the
selector from `fromFetch` or `fromStream`. This mode emits descendants before
their parents, builds the full document and uses null-prototype objects.
It can truncate strings longer than 65,536 UTF-8 bytes.
Use an explicit selector for bounded streaming and strict end-of-input checks.

## Benchmarks

Run `pnpm run bench` in a full Git clone to compare all 32 parser versions.
Use `pnpm run bench --list` to see the versions and workloads, or
`pnpm run bench --verify` to check every value and path without timing.

The [comparison](BENCHMARKS.md#comparing-all-versions) reports throughput,
time to first result and peak memory. Versions with identical callback
parsers share a row. Native `JSON.parse` appears separately because it
needs the complete document.

### Stream delivery

Run `pnpm run bench:streams` to compare callbacks, individual events and
batches with and without paths. It measures stream delivery through an in-memory response,
including iteration, first-result latency and process peak RSS. To vary
chunk size and timed runs, use `pnpm run bench:streams 16384 15`.
Compare coalescing on and off with `pnpm run bench:streams 1024 7 --coalesce`.
Add `--burst 8` to deliver eight chunks per event loop turn.
Use `pnpm run bench:streams 65536 9 --windows 65536` to compare fixed
and adaptive delivery with the same byte ceiling. Add `--reverse` to
repeat in the opposite order.

### Selection

Run `pnpm run bench:select` for the selection benchmarks. To change chunk
size and the number of timed runs, use e.g. `pnpm run bench:select 16384 15`.
Each combination gets its own Node process. The defaults are 65,536-byte
chunks, three warmups, three untimed heap measurements and seven timed runs.

- v19 filters the original all-events parser to the requested paths.
- v20 parses one selected slice at a time.
- `current` is the public selector with validated batching.
- Native decodes the complete UTF-8 input and parses it in one call.

Run `pnpm run bench:select 65536 9 --properties` to focus on property
selection with the public parser. It compares whole records, individual
fields, repeated names at different depths and short keys in compact JSON.
Use `pnpm run bench:select 65536 9 --pick` to compare picking two or three
fields with projecting whole records and joining separate selectors.

Run `pnpm run bench:select 4 9 --utf8` to measure short input chunks.
Each document contains 4,096 records at identical byte offsets. Only the
text changes between ASCII, mixed and multibyte inputs. Timings include
selection and callback delivery. A separate pass checks every value and
path against `JSON.parse`.

Run `pnpm run bench:select 128 9 --split` to exercise values that span
chunks. It measures short and long records, selecting plain or escaped
text, and selecting an ID while skipping the text. Try 1,024 and 65,536
bytes to see how the cost changes as fewer values cross chunk boundaries.

Run `pnpm run bench:select 1024 9 --scan` to measure selecting IDs after
large arrays, matching keys that repeat at different depths and reading
arrays of numbers, literals, strings or nested arrays. Try 128 and 256
bytes for short runs of primitives. The selector benchmarks check each
value and path from the current parser in a separate untimed pass.

The table reports median, minimum and maximum document time, throughput,
median time to first result and the change in live JS heap after GC just
before the last chunk (or with the complete native result live). Heap deltas
exclude input bytes, external buffers and transient allocations. They can
fluctuate around zero and do not measure peak memory.

See [benchmark results and tradeoffs](BENCHMARKS.md) for previous experiments.
