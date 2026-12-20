import type { JsonValue } from 'type-fest';
import { jsonOverTimeV19 } from './attempts/v19-value-intern-arena.js';
import { createParser, selectJson, selectValues, WINDOW_BYTES, type JsonParser, type Selector } from './select.js';

export type JsonEvent = [value: JsonValue, path: string];

function body(response: Response): ReadableStream<Uint8Array> {
  if (!response.body) throw new Error('Response has no body');
  return response.body;
}

export async function fromFetch(
  fetchPromise: Promise<Response>,
  selector?: Selector,
  maxChars?: number,
): Promise<ReadableStream<JsonEvent>> {
  return fromStream(body(await fetchPromise), selector, maxChars);
}

export async function batchesFromFetch(
  fetchPromise: Promise<Response>,
  selector: Selector,
  maxChars?: number,
): Promise<ReadableStream<JsonEvent[]>> {
  return batchesFromStream(body(await fetchPromise), selector, maxChars);
}

export async function valuesFromFetch(
  fetchPromise: Promise<Response>,
  selector: Selector,
  maxChars?: number,
): Promise<ReadableStream<JsonValue>> {
  return valuesFromStream(body(await fetchPromise), selector, maxChars);
}

export async function valueBatchesFromFetch(
  fetchPromise: Promise<Response>,
  selector: Selector,
  maxChars?: number,
): Promise<ReadableStream<JsonValue[]>> {
  return valueBatchesFromStream(body(await fetchPromise), selector, maxChars);
}

export function fromStream(
  source: ReadableStream<Uint8Array>,
  selector?: Selector,
  maxChars?: number,
): ReadableStream<JsonEvent> {
  return readItems(source, (push) => {
    const emit = (value: JsonValue, path: string) => push([value, path]);
    return selector === undefined ? jsonOverTimeV19(emit) : selectJson(selector, emit, maxChars);
  });
}

export function valuesFromStream(
  source: ReadableStream<Uint8Array>,
  selector: Selector,
  maxChars?: number,
): ReadableStream<JsonValue> {
  return readItems(source, (push) => selectValues(selector, push, maxChars));
}

export function batchesFromStream(
  source: ReadableStream<Uint8Array>,
  selector: Selector,
  maxChars?: number,
): ReadableStream<JsonEvent[]> {
  return readBatches(source, (push) => selectJson(selector, (value, path) => push([value, path]), maxChars));
}

export function valueBatchesFromStream(
  source: ReadableStream<Uint8Array>,
  selector: Selector,
  maxChars?: number,
): ReadableStream<JsonValue[]> {
  return readBatches(source, (emit, emitBatch) => createParser(selector, { paths: false, emit, emitBatch }, maxChars));
}

type CreateParser<T> = (push: (item: T) => void) => JsonParser;

function readItems<T>(source: ReadableStream<Uint8Array>, create: CreateParser<T>): ReadableStream<T> {
  return readWindows(source, (output) => {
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
  create: (push: (item: T) => void, pushBatch: (items: T[]) => void) => JsonParser,
): ReadableStream<T[]> {
  return readWindows(source, (output) => {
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
  init: (output: ReadableStreamDefaultController<T>) => Delivery,
): ReadableStream<T> {
  let delivery: Delivery;
  let reader: ReadableStreamDefaultReader<Uint8Array>;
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
              const result = await reader.read();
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
