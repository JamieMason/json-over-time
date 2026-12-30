import { readSync } from 'node:fs';

// One buffer per worker. Copies made while reading stdin would inflate peak RSS.
export function readInput(length: number) {
  const bytes = new Uint8Array(length);
  let offset = 0;
  while (offset < length) {
    const n = readSync(0, bytes, offset, length - offset, null);
    if (!n) throw new Error('Truncated benchmark input');
    offset += n;
  }
  return bytes;
}
