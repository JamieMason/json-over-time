import type { JsonValue } from 'type-fest';
import { JsonOverTime, jsonOverTime } from './index.js';

export type JsonEvent = [JsonValue, string];

export async function fromFetch(fetchPromise: Promise<Response>): Promise<ReadableStream<JsonEvent>> {
  return fetchPromise.then(getReader).then(getJsonReadableStream);
}

function getReader(response: Response): ReadableStreamDefaultReader<Uint8Array> {
  if (!response.body) {
    throw new Error('response.body is undefined');
  }
  const reader = response.body.getReader();
  if (!reader) {
    throw new Error('response.body.getReader() returned undefined');
  }
  return reader;
}

/**
 * Convert byte arrays of JSON data into a
 * Stream of parsed JavaScript Objects, Arrays, Strings etc.
 */
function getJsonReadableStream(reader: ReadableStreamDefaultReader<Uint8Array>): ReadableStream<JsonEvent> {
  return new ReadableStream<JsonEvent>({
    start(controller) {
      const parser: JsonOverTime = jsonOverTime((value, path) => {
        controller.enqueue([value, path]);
      });
      return readNextChunk(controller, reader, parser);
    },
  });
}

/** Parse the next batch of bytes */
async function readNextChunk(
  controller: ReadableStreamDefaultController<JsonEvent>,
  reader: ReadableStreamDefaultReader<Uint8Array>,
  parser: JsonOverTime,
): Promise<ReadableStreamReadResult<JsonEvent> | void> {
  // wait for data
  const { done, value } = await reader.read();

  // clean up now that there is no more data
  if (done) {
    parser.onDone();
    controller.close();
    return;
  }

  // feed the chunk into the parser
  parser.onChunk(value);

  // ask for another batch of bytes
  return readNextChunk(controller, reader, parser);
}
