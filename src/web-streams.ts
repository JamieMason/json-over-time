import type { JsonValue } from 'type-fest';
import { jsonOverTimeV19 } from './attempts/v19-value-intern-arena.js';
import {
  createParser,
  selectJson,
  selectValues,
  windowLimit,
  type JsonParser,
  type Selector,
  type SelectorOptions,
} from './select.js';

export type JsonEvent = [value: JsonValue, path: string];

export interface StreamOptions extends SelectorOptions {
  /** Start small and adjust the window to the number of matches. Defaults to true. */
  adaptiveWindows?: boolean;
  /** After the first delivery, combine small chunks that are already available. */
  coalesce?: boolean;
}

function streamOptions(options: number | StreamOptions = {}): StreamOptions {
  return typeof options === 'number' ? { maxChars: options } : options;
}

function body(response: Response): ReadableStream<Uint8Array> {
  if (!response.body) throw new Error('Response has no body');
  return response.body;
}

export async function fromFetch(
  fetchPromise: Promise<Response>,
  selector?: Selector,
  options?: number | StreamOptions,
): Promise<ReadableStream<JsonEvent>> {
  return fromStream(body(await fetchPromise), selector, options);
}

export async function batchesFromFetch(
  fetchPromise: Promise<Response>,
  selector: Selector,
  options?: number | StreamOptions,
): Promise<ReadableStream<JsonEvent[]>> {
  return batchesFromStream(body(await fetchPromise), selector, options);
}

export async function valuesFromFetch(
  fetchPromise: Promise<Response>,
  selector: Selector,
  options?: number | StreamOptions,
): Promise<ReadableStream<JsonValue>> {
  return valuesFromStream(body(await fetchPromise), selector, options);
}

export async function valueBatchesFromFetch(
  fetchPromise: Promise<Response>,
  selector: Selector,
  options?: number | StreamOptions,
): Promise<ReadableStream<JsonValue[]>> {
  return valueBatchesFromStream(body(await fetchPromise), selector, options);
}

export function fromStream(
  source: ReadableStream<Uint8Array>,
  selector?: Selector,
  options?: number | StreamOptions,
): ReadableStream<JsonEvent> {
  const settings = streamOptions(options);
  return readItems(source, settings, (push) => {
    const emit = (value: JsonValue, path: string) => push([value, path]);
    return selector === undefined ? jsonOverTimeV19(emit) : selectJson(selector, emit, settings);
  });
}

export function valuesFromStream(
  source: ReadableStream<Uint8Array>,
  selector: Selector,
  options?: number | StreamOptions,
): ReadableStream<JsonValue> {
  const settings = streamOptions(options);
  return readItems(source, settings, (push) => selectValues(selector, push, settings));
}

export function batchesFromStream(
  source: ReadableStream<Uint8Array>,
  selector: Selector,
  options?: number | StreamOptions,
): ReadableStream<JsonEvent[]> {
  const settings = streamOptions(options);
  return readBatches(source, settings, (push) => selectJson(selector, (value, path) => push([value, path]), settings));
}

export function valueBatchesFromStream(
  source: ReadableStream<Uint8Array>,
  selector: Selector,
  options?: number | StreamOptions,
): ReadableStream<JsonValue[]> {
  const settings = streamOptions(options);
  return readBatches(source, settings, (emit, emitBatch) =>
    createParser(selector, { paths: false, emit, emitBatch }, settings),
  );
}

type CreateParser<T> = (push: (item: T) => void) => JsonParser;

function readItems<T>(
  source: ReadableStream<Uint8Array>,
  options: StreamOptions,
  create: CreateParser<T>,
): ReadableStream<T> {
  return readWindows(source, options, (output) => {
    let emitted = 0;
    return {
      parser: create((item) => {
        emitted++;
        output.enqueue(item);
      }),
      flush() {
        const delivered = emitted;
        emitted = 0;
        return delivered;
      },
    };
  });
}

/** Deliver one nonempty array per input window, without waiting for another read. */
function readBatches<T>(
  source: ReadableStream<Uint8Array>,
  options: StreamOptions,
  create: (push: (item: T) => void, pushBatch: (items: T[]) => void) => JsonParser,
): ReadableStream<T[]> {
  return readWindows(source, options, (output) => {
    let batch: T[] = [];
    return {
      parser: create(
        (item) => {
          batch.push(item);
        },
        (items) => {
          // A value spanning two windows can finish before this native batch.
          // Keep that prefix, and never flatten an individual array-valued match.
          batch = batch.length ? batch.concat(items) : items;
        },
      ),
      flush() {
        const count = batch.length;
        if (!count) return 0;
        output.enqueue(batch);
        batch = [];
        return count;
      },
    };
  });
}

interface Delivery {
  parser: JsonParser;
  /** Number of matches delivered, including those in a single batch. */
  flush(): number;
}

const FIRST_WINDOW = 1024;
const MIN_WINDOW = 4096;
const TARGET_MATCHES = 4096;

// Aim for at most 4096 matches in the next window, based on observed
// density. Halving keeps the size stable across small variations in input.
function nextWindow(limit: number, bytes: number, count: number): number {
  let size = limit;
  while (size > MIN_WINDOW && count * size > TARGET_MATCHES * bytes) size = Math.max(MIN_WINDOW, Math.floor(size / 2));
  return size;
}

/** Read on demand, even when a source delivers the entire document in one chunk. */
function readWindows<T>(
  source: ReadableStream<Uint8Array>,
  { coalesce, maxWindowBytes, adaptiveWindows = true }: StreamOptions,
  init: (output: ReadableStreamDefaultController<T>) => Delivery,
): ReadableStream<T> {
  const limit = windowLimit(maxWindowBytes);
  let size = adaptiveWindows ? Math.min(limit, FIRST_WINDOW) : limit;
  let delivery: Delivery;
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  let combined: CoalescingReader | undefined;
  let chunk: Uint8Array | undefined;
  let offset = 0;
  let stopped = false;

  async function cancel(reason: unknown) {
    if (stopped) return;
    stopped = true;
    chunk = undefined;
    try {
      await reader.cancel(reason);
    } finally {
      reader.releaseLock();
    }
  }

  return new ReadableStream<T>(
    {
      start(output) {
        delivery = init(output);
        reader = source.getReader();
      },
      async pull(controller) {
        try {
          for (;;) {
            if (!chunk) {
              const result = await (combined ? combined.read(size) : reader.read());
              if (stopped) return;
              if (result.done) {
                delivery.parser.onDone();
                delivery.flush();
                controller.close();
                reader.releaseLock();
                stopped = true;
                return;
              }
              chunk = result.value;
              offset = 0;
            }
            const end = Math.min(offset + size, chunk.length);
            const bytes = end - offset;
            delivery.parser.onChunk(chunk.subarray(offset, end));
            offset = end;
            if (offset === chunk.length) chunk = undefined;
            const count = delivery.flush();
            // Ignore short tails. A single completed match could have
            // consumed most of its bytes in the preceding window.
            if (adaptiveWindows && bytes > 0) {
              if (bytes >= FIRST_WINDOW) size = nextWindow(limit, bytes, count);
              else if (size === FIRST_WINDOW) size = limit;
            }
            if (count) break;
          }
          // Until the consumer receives a match, preserve the source's latency.
          if (coalesce && !combined) combined = new CoalescingReader(reader, limit);
        } catch (error) {
          controller.error(error);
          await cancel(error);
        }
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
}

type ReadResult = ReadableStreamReadResult<Uint8Array>;

// A single caller consumes each returned window synchronously before read()
// is called again. This lets us reuse one buffer for small source chunks.
class CoalescingReader {
  private buffer?: Uint8Array;
  private pending?: Promise<ReadResult>;

  constructor(
    private readonly source: ReadableStreamDefaultReader<Uint8Array>,
    private readonly limit: number,
  ) {}

  async read(windowBytes: number): Promise<ReadResult> {
    const first = await (this.pending ?? this.source.read());
    this.pending = undefined;
    if (first.done || first.value.length > windowBytes / 2) return first;

    const buffer = (this.buffer ??= new Uint8Array(this.limit));
    buffer.set(first.value);
    let size = first.value.length;
    // Bound the amount of lookahead even for one-byte or empty chunks.
    for (let reads = 1; reads < 128 && size < windowBytes; reads++) {
      let ready: ReadResult | undefined;
      const next = this.source.read();
      next.then(
        (result) => {
          ready = result;
        },
        () => {
          // Keep the rejection on the original promise for the next read.
        },
      );
      // Give an already settled read one microtask to deliver its result.
      // A slow source cannot hold up the values we have already collected.
      await Promise.resolve();
      if (!ready || ready.done || size + ready.value.length > windowBytes) {
        // Preserve the read, including EOF, errors and chunks that do not fit.
        this.pending = next;
        break;
      }
      buffer.set(ready.value, size);
      size += ready.value.length;
    }
    return { done: false, value: buffer.subarray(0, size) };
  }
}
