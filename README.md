# json-over-time

Process records from a JSON array as they arrive, or stream just the fields you need.

```ts
import { valuesFromFetch } from 'json-over-time';

const logins = await valuesFromFetch(fetch('/events.json'), ['*', 'actor', 'login']);
for await (const login of logins) {
  console.log(login);
}
```

You can display the first actor's login while the rest of the response downloads.
Use `['*']` to receive each complete event instead.

## Benchmarks

We read a 100 MB file at 25 MB/s through a local `Response`.
`json-over-time` delivered the first event **over four seconds earlier**
than `response.json()`. Peak memory for the Node process was **82% lower**.

| Method            | First event | All events checked | Peak memory |
| ----------------- | ----------: | -----------------: | ----------: |
| `json-over-time`  |     3.48 ms |        4,001.07 ms |  108.44 MiB |
| `response.json()` | 4,179.08 ms |        4,181.63 ms |  614.97 MiB |

Both readers checked all 43,481 event IDs in order.
We streamed complete events with `valueBatchesFromStream(response.body, ['*'])`.

These are medians from nine runs on Node 26.13.1 with an Apple M5 Pro.
The test simulated bandwidth without network latency.

The current parser (v32) averaged 457.6 MB/s across ten in-memory tests (geometric mean).
See the [full results](BENCHMARKS.md) or repeat the tests with `pnpm run bench:suite`.

[Selectors](#choosing-a-selector) · [Picking fields](#picking-several-properties) · [Values and paths](#values-and-paths) · [Batches](#receiving-batches) · [Callbacks](#feeding-chunks-directly) · [Limits and errors](#size-limits-and-errors) · [Tuning](#tuning-input-windows)

## Choosing a selector

Every parser needs a selector, an array that tells it what to return.
Each `'*'` matches one level of array elements. Other strings match exact property names.
You can't select a property named `*` directly.

| Selector                             | What you receive                                                                      |
| ------------------------------------ | ------------------------------------------------------------------------------------- |
| `['*']`                              | Every element of a top-level array                                                    |
| `['items', '*']`                     | Every element of the `items` array                                                    |
| `['*', 'actor', 'login']`            | Each event's actor login                                                              |
| `['items', '*', pick('id', 'name')]` | Just `id` and `name` from each object in `items`                                      |
| `['data.v1', 'items', '*', '*']`     | Each element of the nested arrays in `items` under the key `data.v1`                  |
| `[]`                                 | The whole document as one value, subject to the [size limit](#size-limits-and-errors) |

The parser skips missing keys and returns explicit `null` values.

If a key repeats, selecting it returns every value in order.
Selecting the whole object keeps the last value, as `JSON.parse()` does.

### Picking several properties

End the selector with `pick()` to keep several fields from each object.

```ts
import { fromFetch, pick } from 'json-over-time';

const events = await fromFetch(fetch('/events.json'), ['*', pick('id', 'actor')]);
for await (const [event, path] of events) {
  console.log(path, event); // '0', { id: '42', actor: { login: 'Ada' } }
}
```

Only objects match `pick()`. You receive the selected fields when each object closes.

`pick()` keeps explicit `null` values, skips missing fields and returns `{}` if no fields match.
Each field appears once, with its last value.

## Values and paths

`valuesFromFetch` gives you each value on its own.
`fromFetch` gives you `[value, path]` pairs such as `['Ada', '0.actor.login']`.

| Input and delivery               | Values only              | With paths          |
| -------------------------------- | ------------------------ | ------------------- |
| `fetch()`, one match at a time   | `valuesFromFetch`        | `fromFetch`         |
| Byte stream, one match at a time | `valuesFromStream`       | `fromStream`        |
| `fetch()`, in batches            | `valueBatchesFromFetch`  | `batchesFromFetch`  |
| Byte stream, in batches          | `valueBatchesFromStream` | `batchesFromStream` |
| Synchronous callback             | `selectValues`           | `selectJson`        |

Paths separate keys and array indices with dots.
Empty keys and keys containing dots can make paths ambiguous.

The byte stream functions read a `ReadableStream<Uint8Array>` on demand.
Cancelling the output stream cancels the source.

## Receiving batches

Each batch is a new, non-empty array of matches. If you select an array, it stays intact.

```ts
import { valueBatchesFromFetch } from 'json-over-time';

const batches = await valueBatchesFromFetch(fetch('/events.json'), ['*', 'id']);
for await (const ids of batches) {
  console.log(ids);
}
```

Batch sizes vary. By default, the parser sends complete matches without waiting for another chunk.

## Feeding chunks directly

`selectJson` calls your function with `(value, path)` for each match.
`selectValues` passes only the value and skips building paths.

```ts
import { createReadStream } from 'node:fs';
import { selectJson } from 'json-over-time';

const parser = selectJson(['items', '*'], (item, path) => {
  console.log(path, item);
});
for await (const bytes of createReadStream('data.json')) {
  parser.onChunk(bytes);
}
parser.onDone();
```

Call `onDone()` once after the last UTF-8 chunk.
It finishes reading a top-level number and checks for incomplete input.

Reuse the parser after `onDone()` succeeds. Discard it after an error.

## Size limits and errors

By default, a match longer than 1,048,576 UTF-16 code units causes a `RangeError`.
The parser counts the original JSON text, including quotes and escapes.

For large records, select a nested field or raise `maxChars`.
Pass an options object or a number as the third argument.

```ts
import { valuesFromFetch } from 'json-over-time';

const events = await valuesFromFetch(fetch('/events.json'), ['*'], { maxChars: 2_000_000 });
```

With `pick()`, the limit applies separately to each requested field, including each occurrence of a duplicate key.

The parser validates each match before returning it.
A syntax error can still stop the stream after you've received some matches.

## Tuning input windows

The parser processes each chunk in sections called windows. A value can span several windows.

Set these options in the third argument. Only streams support `adaptiveWindows` and `coalesce`.

| Option            | Default | When to change it                                                                       |
| ----------------- | ------- | --------------------------------------------------------------------------------------- |
| `maxWindowBytes`  | 65,536  | Smaller windows can reduce memory use. Choose a whole number from 1 to 1,048,576 bytes. |
| `adaptiveWindows` | `true`  | Set to `false` for fixed windows. Callbacks always use fixed windows.                   |
| `coalesce`        | `false` | Set to `true` if small chunks arrive in bursts.                                         |

The source chunk, a single match and values you keep can each exceed the window size.

<details>
<summary>How windows affect delivery and memory</summary>

By default, streams start with up to 1 KiB and adjust the window as they read.
They aim for 4,096 matches or fewer per window, but the count can be higher.

The parser can hold the current chunk and queue one window of matches.
When it uses `JSON.parse()` for a batch, it may briefly hold fields outside your selection.

By default, a batch ends at the next chunk or window boundary.
If parsing fails, the stream rejects the read and discards that window's pending batch.

</details>

<details>
<summary>Combining small input chunks</summary>

After the first result, `coalesce` can combine up to 128 available chunks per window.
It reuses a buffer of `maxWindowBytes` bytes.

If the next chunk isn't ready, the parser processes the bytes it has.
This can leave one read pending while your code pauses.

Leave `coalesce` off if you need to control each read.

</details>
