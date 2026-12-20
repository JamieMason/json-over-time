import type { JsonValue } from 'type-fest';
import { jsonOverTimeV19 } from './attempts/v19-value-intern-arena.js';
import { createParser, selectJson, selectValues, WINDOW_BYTES, type JsonParser, type Selector } from './select.js';

export type JsonEvent = [value: JsonValue, path: string];

export interface StreamOptions {
  /** Maximum UTF-16 source length of a selected match. */
  maxChars?: number;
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
  const { maxChars, coalesce } = streamOptions(options);
  return readItems(source, coalesce, (push) => {
    const emit = (value: JsonValue, path: string) => push([value, path]);
    return selector === undefined ? jsonOverTimeV19(emit) : selectJson(selector, emit, maxChars);
  });
}

export function valuesFromStream(
  source: ReadableStream<Uint8Array>,
  selector: Selector,
  options?: number | StreamOptions,
): ReadableStream<JsonValue> {
  const { maxChars, coalesce } = streamOptions(options);
  return readItems(source, coalesce, (push) => selectValues(selector, push, maxChars));
}

export function batchesFromStream(
  source: ReadableStream<Uint8Array>,
  selector: Selector,
  options?: number | StreamOptions,
): ReadableStream<JsonEvent[]> {
  const { maxChars, coalesce } = streamOptions(options);
  return readBatches(source, coalesce, (push) => selectJson(selector, (value, path) => push([value, path]), maxChars));
}

export function valueBatchesFromStream(
  source: ReadableStream<Uint8Array>,
  selector: Selector,
  options?: number | StreamOptions,
): ReadableStream<JsonValue[]> {
  const { maxChars, coalesce } = streamOptions(options);
  return readBatches(source, coalesce, (emit, emitBatch) =>
    createParser(selector, { paths: false, emit, emitBatch }, maxChars),
  );
}

type CreateParser<T> = (push: (item: T) => void) => JsonParser;

function readItems<T>(
  source: ReadableStream<Uint8Array>,
  coalesce: boolean | undefined,
  create: CreateParser<T>,
): ReadableStream<T> {
  return readWindows(source, coalesce, (output) => {
    let emitted = false;
    return {
      parser: create((item) => {
        emitted = true;
        output.enqueue(item);
      }),
      flush() {
        const delivered = emitted;
        emitted = false;
        return delivered;
      },
    };
  });
}

/** Deliver one nonempty array per input window, without waiting for another read. */
function readBatches<T>(
  source: ReadableStream<Uint8Array>,
  coalesce: boolean | undefined,
  create: (push: (item: T) => void, pushBatch: (items: T[]) => void) => JsonParser,
): ReadableStream<T[]> {
  return readWindows(source, coalesce, (output) => {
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
        if (!batch.length) return false;
        output.enqueue(batch);
        batch = [];
        return true;
      },
    };
  });
}

interface Delivery {
  parser: JsonParser;
  /** Returns true if this window satisfied a pending read. */
  flush(): boolean;
}

/** Read on demand, even when a source delivers the entire document in one chunk. */
function readWindows<T>(
  source: ReadableStream<Uint8Array>,
  coalesce: boolean | undefined,
  init: (output: ReadableStreamDefaultController<T>) => Delivery,
): ReadableStream<T> {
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
          do {
            if (!chunk) {
              const result = await (combined ?? reader).read();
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
            const end = Math.min(offset + WINDOW_BYTES, chunk.length);
            delivery.parser.onChunk(chunk.subarray(offset, end));
            offset = end;
            if (offset === chunk.length) chunk = undefined;
          } while (!delivery.flush());
          // Until the consumer receives a match, preserve the source's latency.
          if (coalesce && !combined) combined = new CoalescingReader(reader);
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

  constructor(private readonly source: ReadableStreamDefaultReader<Uint8Array>) {}

  async read(): Promise<ReadResult> {
    const first = await (this.pending ?? this.source.read());
    this.pending = undefined;
    if (first.done || first.value.length > WINDOW_BYTES / 2) return first;

    const buffer = (this.buffer ??= new Uint8Array(WINDOW_BYTES));
    buffer.set(first.value);
    let size = first.value.length;
    // Bound the amount of lookahead even for one-byte or empty chunks.
    for (let reads = 1; reads < 128 && size < WINDOW_BYTES; reads++) {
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
      if (!ready || ready.done || size + ready.value.length > WINDOW_BYTES) {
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
