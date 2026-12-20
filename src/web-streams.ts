import type { JsonValue } from 'type-fest';
import { jsonOverTimeV19 } from './attempts/v19-value-intern-arena.js';
import { selectJson, WINDOW_BYTES, type JsonParser, type Selector } from './select.js';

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

export function fromStream(
  source: ReadableStream<Uint8Array>,
  selector?: Selector,
  maxChars?: number,
): ReadableStream<JsonEvent> {
  return readWindows(source, (output) => {
    let emitted = false;
    const emit = (value: JsonValue, path: string) => {
      emitted = true;
      output.enqueue([value, path]);
    };
    return {
      parser: selector === undefined ? jsonOverTimeV19(emit) : selectJson(selector, emit, maxChars),
      flush() {
        const delivered = emitted;
        emitted = false;
        return delivered;
      },
    };
  });
}

/** Deliver one nonempty array per input window, without waiting for another read. */
export function batchesFromStream(
  source: ReadableStream<Uint8Array>,
  selector: Selector,
  maxChars?: number,
): ReadableStream<JsonEvent[]> {
  return readWindows(source, (output) => {
    let batch: JsonEvent[] = [];
    return {
      parser: selectJson(
        selector,
        (value, path) => {
          batch.push([value, path]);
        },
        maxChars,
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
