import * as fc from 'fast-check';
import { expect, test } from 'vitest';
import { EACH, selectValues, type JsonValue } from './index.js';
import { Utf8Decoder } from './utf8.js';

const encode = (text: string) => new TextEncoder().encode(text);
const pad = 'a'.repeat(64);

test('preserves UTF-8 boundaries, noncharacters and leading U+FEFF across decoder switches', () => {
  const points = [0, 0x7f, 0x80, 0x7ff, 0x800, 0xd7ff, 0xe000, 0xfeff, 0xffff, 0x10000, 0x10ffff];
  const decoder = new Utf8Decoder();
  for (const point of points) {
    const value = String.fromCodePoint(point);
    const bytes = encode(value);
    for (let split = 0; split <= bytes.length; split++) {
      for (const [before, after] of [
        ['', pad],
        [pad, ''],
        [pad, pad],
        ['', ''],
      ] as const) {
        const left = Uint8Array.from([...encode(before), ...bytes.subarray(0, split)]);
        const right = Uint8Array.from([...bytes.subarray(split), ...encode(after)]);
        const first = decoder.decode(left);
        left.fill(0);
        expect(decoder.decode(new Uint8Array())).toBe('');
        expect(first + decoder.decode(right)).toBe(before + value + after);
        decoder.finish();
      }
    }
  }
});

test('rejects overlong forms, surrogates, out-of-range code points and broken continuations', () => {
  for (const bytes of [
    [0x80],
    [0xbf],
    [0xc0, 0x80],
    [0xc1, 0xbf],
    [0xc2, 0x7f],
    [0xdf, 0xc0],
    [0xe0, 0x9f, 0xbf],
    [0xe2, 0x82, 0x41],
    [0xed, 0xa0, 0x80],
    [0xed, 0xbf, 0xbf],
    [0xf0, 0x8f, 0xbf, 0xbf],
    [0xf4, 0x90, 0x80, 0x80],
    [0xf5, 0x80, 0x80, 0x80],
    [0xff],
  ]) {
    for (let split = 0; split <= bytes.length; split++) {
      for (const [left, right] of [
        ['', pad],
        [pad, ''],
        ['', ''],
      ] as const) {
        const decoder = new Utf8Decoder();
        expect(() => {
          decoder.decode(Uint8Array.from([...encode(left), ...bytes.slice(0, split)]));
          decoder.decode(Uint8Array.from([...bytes.slice(split), ...encode(right)]));
        }).toThrow(TypeError);
      }
    }
  }
});

test('checks truncated sequences at EOF in selected and skipped data', () => {
  for (const padding of ['', pad]) {
    for (const bytes of [[0xc2], [0xe2], [0xe2, 0x82], [0xf0, 0x90, 0x80]]) {
      for (const name of ['key', 'missing']) {
        const parser = selectValues([name], () => {
          throw new Error('Incomplete value emitted');
        });
        parser.onChunk(encode('{"key":"'));
        parser.onChunk(Uint8Array.from([...encode(padding), ...bytes]));
        expect(() => parser.onDone()).toThrow(TypeError);
      }
    }
  }
});

test('handles short windows, split scalar limits and repeated documents', () => {
  const values: JsonValue[] = [];
  const parser = selectValues([EACH], (v) => values.push(v), { maxWindowBytes: 1, maxChars: 4 });
  for (const json of ['["🍓"]', '["\\n"]', '["\ufeff"]']) {
    parser.onChunk(encode(json));
    parser.onDone();
  }
  expect(values).toStrictEqual(['🍓', '\n', '\ufeff']);
  expect(() => parser.onChunk(encode('["🍓a"]'))).toThrow(RangeError);
});

test('emits exactly what the fatal streaming decoder emits at each boundary', () => {
  fc.assert(
    fc.property(
      fc.array(fc.oneof(fc.uint8Array({ maxLength: 8 }), fc.string({ unit: 'binary', maxLength: 80 }).map(encode)), {
        minLength: 1,
        maxLength: 15,
      }),
      (chunks) => {
        const actual = new Utf8Decoder();
        const reference = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
        for (const bytes of chunks) {
          let text: string;
          try {
            text = reference.decode(bytes, { stream: true });
          } catch {
            expect(() => actual.decode(bytes)).toThrow(TypeError);
            return;
          }
          expect(actual.decode(bytes)).toBe(text);
        }
        try {
          reference.decode();
        } catch {
          expect(() => actual.finish()).toThrow(TypeError);
          return;
        }
        actual.finish();
      },
    ),
    { numRuns: 500 },
  );
});
