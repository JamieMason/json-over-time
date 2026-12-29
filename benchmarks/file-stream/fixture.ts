import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

// Only the parent reads the seed document. Workers need one cycle of IDs to
// check the order of every event without keeping a second document in memory.
export function prepareEvents(events: { id: string }[]) {
  if (!events.length) throw new Error('The seed must contain events');
  return events.map((event) => {
    if (typeof event.id !== 'string') throw new Error('Expected an event with a string ID');
    const json = JSON.stringify(event);
    return { id: event.id, json, bytes: Buffer.byteLength(json) };
  });
}

export async function writeFixture(file: string, bytes: number, events: ReturnType<typeof prepareEvents>) {
  let count = 0;
  let remaining = bytes - 2; // Opening and closing brackets.
  let codeUnits = bytes;

  function* chunks() {
    let block = '[';
    for (;;) {
      const event = events[count % events.length]!;
      const size = event.bytes + (count ? 1 : 0);
      if (size > remaining) break;
      if (count) block += ',';
      block += event.json;
      remaining -= size;
      codeUnits -= event.bytes - event.json.length;
      count++;
      if (block.length >= 1024 * 1024) {
        yield block;
        block = '';
      }
    }
    if (!count) throw new Error('The requested file is too small for one event');
    // Leave the final record intact and fill less than one record with JSON whitespace.
    yield block + ' '.repeat(remaining) + ']';
  }

  await pipeline(chunks(), createWriteStream(file));
  return { file, bytes, count, codeUnits, ids: events.map((e) => e.id) };
}

export type Fixture = Awaited<ReturnType<typeof writeFixture>>;
