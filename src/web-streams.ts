import type { JsonValue } from 'type-fest';
import { jsonOverTimeV19 } from './attempts/v19-value-intern-arena.js';
import { selectJson, WINDOW_BYTES, type Selector } from './select.js';

export type JsonEvent = [value: JsonValue, path: string];

export async function fromFetch(
  fetchPromise: Promise<Response>,
  selector?: Selector,
  maxChars?: number,
): Promise<ReadableStream<JsonEvent>> {
  const response = await fetchPromise;
  if (!response.body) throw new Error('Response has no body');
  return fromStream(response.body, selector, maxChars);
}

/** Read on demand, even when a source delivers the entire document in one chunk. */
export function fromStream(
  source: ReadableStream<Uint8Array>,
  selector?: Selector,
  maxChars?: number,
): ReadableStream<JsonEvent> {
  let controller: ReadableStreamDefaultController<JsonEvent>;
  let emitted = false;
  const emit = (value: JsonValue, path: string) => {
    emitted = true;
    controller.enqueue([value, path]);
  };
  const parser = selector === undefined ? jsonOverTimeV19(emit) : selectJson(selector, emit, maxChars);
  const reader = source.getReader();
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

  return new ReadableStream<JsonEvent>(
    {
      start(output) {
        controller = output;
      },
      async pull() {
        emitted = false;
        try {
          while (!emitted) {
            if (!chunk) {
              const result = await reader.read();
              if (stopped) return;
              if (result.done) {
                parser.onDone();
                controller.close();
                reader.releaseLock();
                stopped = true;
                return;
              }
              chunk = result.value;
              offset = 0;
            }
            const end = Math.min(offset + WINDOW_BYTES, chunk.length);
            parser.onChunk(chunk.subarray(offset, end));
            offset = end;
            if (offset === chunk.length) chunk = undefined;
          }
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
