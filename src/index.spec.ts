import * as fc from 'fast-check';
import { JsonValue } from 'type-fest';
import { describe, expect, test } from 'vitest';
import { ATTEMPTS } from './attempts/registry.js';
import { jsonOverTimeV13 } from './attempts/v13-hand-rolled-number.js';
import { jsonOverTimeV17 } from './attempts/v17-cheap-number-decode.js';
import { jsonOverTimeV18 } from './attempts/v18-intern-string-values.js';
import { jsonOverTimeV19 } from './attempts/v19-value-intern-arena.js';

type JsonEvent = [JsonValue, string];

const encoder = new TextEncoder();

describe.each(ATTEMPTS)('$id $name', (a) => {
  const jsonOverTime = a.factory;

  function collectEvents(json: string): JsonEvent[] {
    const bytes = encoder.encode(json);
    const events: JsonEvent[] = [];
    const parser = jsonOverTime((value, path) => events.push([value, path]));
    parser.onChunk(bytes);
    parser.onDone();
    return events;
  }

  function parse(json: string): JsonValue {
    const events = collectEvents(json);
    if (!events.length) throw new Error('No events emitted');
    const lastEvent = events[events.length - 1];
    if (!lastEvent) throw new Error('Last event is undefined');
    return lastEvent[0];
  }

  function parseChunked(json: string, chunkSize = 1): JsonValue {
    const bytes = encoder.encode(json);
    const events: JsonEvent[] = [];
    const parser = jsonOverTime((value, path) => events.push([value, path]));
    for (let i = 0; i < bytes.length; i += chunkSize) {
      parser.onChunk(bytes.slice(i, i + chunkSize));
    }
    parser.onDone();
    if (!events.length) throw new Error('No events emitted');
    const lastEvent = events[events.length - 1];
    if (!lastEvent) throw new Error('Last event is undefined');
    return lastEvent[0];
  }

  test('correctly parse valid JSON', () => {
    fc.assert(
      fc.property(fc.json(), (json) => {
        const events = collectEvents(json);
        const lastEvent = events[events.length - 1];
        if (!lastEvent) throw new Error('Last event is undefined');
        const [parsed] = lastEvent;
        return JSON.stringify(parsed) === json;
      }),
    );
  });

  test('preserves a leading U+FEFF inside keys and string values', () => {
    const json = '{"\uFEFFkey":"\uFEFFvalue","key":"value"}';
    expect(JSON.stringify(parseChunked(json))).toBe(json);
  });

  test('correctly parse valid unicode JSON', () => {
    fc.assert(
      fc.property(fc.json({ stringUnit: 'binary' }), (json) => {
        const events = collectEvents(json);
        const lastEvent = events[events.length - 1];
        if (!lastEvent) throw new Error('Last event is undefined');
        const [parsed] = lastEvent;
        return JSON.stringify(parsed) === json;
      }),
    );
  });

  describe('null', () => {
    test('parses null', () => {
      expect(parse('null')).toBeNull();
    });
    test('emits a single event with empty path', () => {
      expect(collectEvents('null')).toEqual([[null, '']]);
    });
  });

  describe('booleans', () => {
    test('parses true', () => expect(parse('true')).toBe(true));
    test('parses false', () => expect(parse('false')).toBe(false));
    test('true emits single event', () => expect(collectEvents('true')).toEqual([[true, '']]));
    test('false emits single event', () => expect(collectEvents('false')).toEqual([[false, '']]));
  });

  describe('numbers', () => {
    test('parses zero', () => expect(parse('0')).toBe(0));
    test('parses single-digit', () => expect(parse('7')).toBe(7));
    test('parses multi-digit', () => expect(parse('42')).toBe(42));
    test('parses large int', () => expect(parse('1234567890')).toBe(1234567890));
    test('parses negative', () => expect(parse('-1')).toBe(-1));
    test('parses large negative', () => expect(parse('-9999')).toBe(-9999));
    test('parses float', () => expect(parse('3.14')).toBe(3.14));
    test('parses negative float', () => expect(parse('-2.5')).toBe(-2.5));
    test('parses 0.5', () => expect(parse('0.5')).toBe(0.5));
    test('parses 1e10', () => expect(parse('1e10')).toBe(1e10));
    test('parses 1E10', () => expect(parse('1E10')).toBe(1e10));
    test('parses 2.5e+3', () => expect(parse('2.5e+3')).toBe(2500));
    test('parses 1.5e-3', () => expect(parse('1.5e-3')).toBe(0.0015));
    test('root number empty path', () => expect(collectEvents('42')).toEqual([[42, '']]));
  });

  describe('strings', () => {
    test('empty', () => expect(parse('""')).toBe(''));
    test('hello', () => expect(parse('"hello"')).toBe('hello'));
    test('with spaces', () => expect(parse('"hello world"')).toBe('hello world'));
    test('escaped quote', () => expect(parse('"say \\"hi\\""')).toBe('say "hi"'));
    test('escaped backslash', () => expect(parse('"back\\\\slash"')).toBe('back\\slash'));
    test('escaped slash', () => expect(parse('"a\\/b"')).toBe('a/b'));
    test('\\n', () => expect(parse('"line1\\nline2"')).toBe('line1\nline2'));
    test('\\t', () => expect(parse('"col1\\tcol2"')).toBe('col1\tcol2'));
    test('\\r', () => expect(parse('"a\\rb"')).toBe('a\rb'));
    test('\\b', () => expect(parse('"a\\bb"')).toBe('a\bb'));
    test('\\f', () => expect(parse('"a\\fb"')).toBe('a\fb'));
    test('\\u0041', () => expect(parse('"\\u0041"')).toBe('A'));
    test('\\u004F', () => expect(parse('"\\u004F"')).toBe('O'));
    test('\\u2764', () => expect(parse('"\\u2764"')).toBe('❤'));
    test('\\u0000', () => expect(parse('"\\u0000"')).toBe(String.fromCharCode(0)));
    test('multi escape', () => expect(parse('"\\n\\t\\r"')).toBe('\n\t\r'));
    test('é', () => expect(parse(JSON.stringify('é'))).toBe('é'));
    test('中', () => expect(parse(JSON.stringify('中'))).toBe('中'));
    test('root single event', () => expect(collectEvents('"hi"')).toEqual([['hi', '']]));
    test('digits', () => expect(parse('"abc123"')).toBe('abc123'));
  });

  describe('arrays', () => {
    test('empty', () => expect(parse('[]')).toEqual([]));
    test('[null]', () => expect(parse('[null]')).toEqual([null]));
    test('[1]', () => expect(parse('[1]')).toEqual([1]));
    test('[1,2,3]', () => expect(parse('[1,2,3]')).toEqual([1, 2, 3]));
    test('strings', () => expect(parse('["a","b","c"]')).toEqual(['a', 'b', 'c']));
    test('booleans', () => expect(parse('[true,false]')).toEqual([true, false]));
    test('mixed', () => expect(parse('[1,"two",true,null]')).toEqual([1, 'two', true, null]));
    test('nested', () =>
      expect(parse('[[1,2],[3,4]]')).toEqual([
        [1, 2],
        [3, 4],
      ]));
    test('deeply nested', () => expect(parse('[[[1]]]')).toEqual([[[1]]]));
    test('whitespace', () => expect(parse('[ 1 , 2 , 3 ]')).toEqual([1, 2, 3]));
    test('newlines', () => expect(parse('[\n  1,\n  2\n]')).toEqual([1, 2]));
    test('negatives', () => expect(parse('[-1,-2]')).toEqual([-1, -2]));
    test('with object', () => expect(parse('[{"a":1}]')).toEqual([{ a: 1 }]));
  });

  describe('objects', () => {
    test('empty', () => expect(parse('{}')).toEqual({}));
    test('string val', () => expect(parse('{"key":"value"}')).toEqual({ key: 'value' }));
    test('number val', () => expect(parse('{"n":42}')).toEqual({ n: 42 }));
    test('booleans', () => expect(parse('{"a":true,"b":false}')).toEqual({ a: true, b: false }));
    test('null val', () => expect(parse('{"x":null}')).toEqual({ x: null }));
    test('multiple keys', () => expect(parse('{"a":1,"b":2,"c":3}')).toEqual({ a: 1, b: 2, c: 3 }));
    test('nested', () => expect(parse('{"a":{"b":1}}')).toEqual({ a: { b: 1 } }));
    test('deeply nested', () => expect(parse('{"a":{"b":{"c":true}}}')).toEqual({ a: { b: { c: true } } }));
    test('with array', () => expect(parse('{"arr":[1,2,3]}')).toEqual({ arr: [1, 2, 3] }));
    test('whitespace', () => expect(parse('{ "key" : "value" }')).toEqual({ key: 'value' }));
    test('key w/ spaces', () => expect(parse('{"hello world":1}')).toEqual({ 'hello world': 1 }));
    test('negative val', () => expect(parse('{"n":-5}')).toEqual({ n: -5 }));
    test('contains array', () => expect(parse('{"items":[1,2]}')).toEqual({ items: [1, 2] }));
  });

  describe('path tracking', () => {
    test('root array indices', () => {
      const events = collectEvents('[1,2,3]');
      expect(events).toContainEqual([1, '0']);
      expect(events).toContainEqual([2, '1']);
      expect(events).toContainEqual([3, '2']);
    });
    test('root array empty path', () => {
      const events = collectEvents('[1,2,3]');
      expect(events[events.length - 1]).toEqual([[1, 2, 3], '']);
    });
    test('root object keys', () => {
      const events = collectEvents('{"a":1,"b":2}');
      expect(events).toContainEqual([1, 'a']);
      expect(events).toContainEqual([2, 'b']);
    });
    test('nested object dots', () => {
      const events = collectEvents('{"a":{"b":1}}');
      expect(events).toContainEqual([1, 'a.b']);
    });
    test('nested array dots', () => {
      const events = collectEvents('[[1,2]]');
      expect(events).toContainEqual([1, '0.0']);
      expect(events).toContainEqual([2, '0.1']);
    });
    test('object array combined', () => {
      const events = collectEvents('{"items":[10,20]}');
      expect(events).toContainEqual([10, 'items.0']);
      expect(events).toContainEqual([20, 'items.1']);
    });
    test('deeply nested', () => {
      const events = collectEvents('{"a":{"b":{"c":42}}}');
      expect(events).toContainEqual([42, 'a.b.c']);
    });
  });

  describe('whitespace', () => {
    test('leading spaces', () => expect(parse('   42')).toBe(42));
    test('leading tab', () => expect(parse('\t42')).toBe(42));
    test('leading newline', () => expect(parse('\n42')).toBe(42));
    test('leading CR', () => expect(parse('\r42')).toBe(42));
    test('mixed leading', () => expect(parse(' \t\n\r42')).toBe(42));
    test('object colon', () => expect(parse('{ "k" : 1 }')).toEqual({ k: 1 }));
    test('array commas', () => expect(parse('[ 1 , 2 ]')).toEqual([1, 2]));
  });

  describe('chunked', () => {
    test('null', () => expect(parseChunked('null')).toBeNull());
    test('true', () => expect(parseChunked('true')).toBe(true));
    test('false', () => expect(parseChunked('false')).toBe(false));
    test('123', () => expect(parseChunked('123')).toBe(123));
    test('hello', () => expect(parseChunked('"hello"')).toBe('hello'));
    test('[1,2,3]', () => expect(parseChunked('[1,2,3]')).toEqual([1, 2, 3]));
    test('{a:1}', () => expect(parseChunked('{"a":1}')).toEqual({ a: 1 }));
    test('complex 1-byte', () => {
      const json = JSON.stringify({ arr: [1, 'two', null, true], n: 3.14 });
      expect(parseChunked(json)).toEqual(JSON.parse(json));
    });
    test('complex 2-byte', () => {
      const json = JSON.stringify({ a: 1, b: [2, 3] });
      expect(parseChunked(json, 2)).toEqual(JSON.parse(json));
    });
    test('complex 3-byte', () => {
      const json = JSON.stringify({ x: 'hello', y: [true, null, 42] });
      expect(parseChunked(json, 3)).toEqual(JSON.parse(json));
    });
    test('rich payload', () => {
      const json = '{"name":"Alice","age":30,"scores":[100,95,87],"active":true}';
      expect(parseChunked(json)).toEqual(JSON.parse(json));
    });
  });

  describe('errors', () => {
    test('invalid escape', () => expect(() => parse('"\\x"')).toThrow());
    test('trailing comma', () => expect(() => parse('{"a":1,}')).toThrow());
    test('missing colon', () => expect(() => parse('{"a" 1}')).toThrow());
    test('-z', () => expect(() => parse('-z')).toThrow());
    test('[1!2]', () => expect(() => parse('[1!2]')).toThrow());
    test('invalid utf8', () => {
      const bytes = new Uint8Array([0x22, 0xc3, 0x00, 0x22]);
      const parser = jsonOverTime(() => {});
      expect(() => {
        parser.onChunk(bytes);
        parser.onDone();
      }).toThrow();
    });
  });
});

// Plan-13 / plan-17 specific: attempts that bypass Number(TextDecoder.decode())
// must produce the exact same double as JSON.parse for every input — including
// overflow fallback, fractional precision, very large/small exponents, and -0.
// v17 additionally builds the string itself (asciiToString), so it must match
// on token shapes that exercise every arm of its length switch. Higher numRuns
// here to exercise the boundary cases the property test cares about.
describe.each([
  ['v13', jsonOverTimeV13],
  ['v17', jsonOverTimeV17],
])('%s — number decoder exactness', (_id, factory) => {
  function parseV13Number(jsonNumberStr: string): unknown {
    const events: unknown[] = [];
    const parser = factory((value) => events.push(value));
    parser.onChunk(encoder.encode(jsonNumberStr));
    parser.onDone();
    return events[events.length - 1];
  }

  test('preserves -0', () => {
    expect(Object.is(parseV13Number('-0'), -0)).toBe(true);
  });

  test('preserves -0.0', () => {
    expect(Object.is(parseV13Number('-0.0'), -0)).toBe(true);
  });

  test('integer at MAX_SAFE_INTEGER + 2 falls back correctly', () => {
    // 9007199254740993 is 2^53 + 1, not exactly representable; JSON.parse
    // returns 9007199254740992. Our fallback must match.
    expect(parseV13Number('9007199254740993')).toBe(9007199254740992);
  });

  test('17-digit integer matches JSON.parse', () => {
    expect(parseV13Number('12345678901234567')).toBe(JSON.parse('12345678901234567'));
  });

  test('very large exponent (1e308) falls back', () => {
    expect(parseV13Number('1e308')).toBe(1e308);
  });

  test('very small exponent (1e-308)', () => {
    expect(parseV13Number('1e-308')).toBe(1e-308);
  });

  test('subnormal 5e-324', () => {
    expect(parseV13Number('5e-324')).toBe(5e-324);
  });

  test('exact-power-of-10 boundary 1e22', () => {
    expect(parseV13Number('1e22')).toBe(1e22);
  });

  test('one beyond exact range 1e23 falls back', () => {
    expect(parseV13Number('1e23')).toBe(1e23);
  });

  test('15-digit fractional', () => {
    expect(parseV13Number('1.234567890123456')).toBe(JSON.parse('1.234567890123456'));
  });

  test('16-digit fractional falls back', () => {
    expect(parseV13Number('1.2345678901234567')).toBe(JSON.parse('1.2345678901234567'));
  });

  test('overflow to Infinity (1e309)', () => {
    expect(parseV13Number('1e309')).toBe(JSON.parse('1e309'));
  });

  test('underflow to 0 (1e-330)', () => {
    expect(parseV13Number('1e-330')).toBe(JSON.parse('1e-330'));
  });

  test('0.1 is not re-derived by arithmetic', () => {
    expect(parseV13Number('0.1')).toBe(0.1);
  });

  test('largest finite double', () => {
    expect(parseV13Number('1.7976931348623157e308')).toBe(1.7976931348623157e308);
  });

  test('18-digit significand', () => {
    expect(parseV13Number('123456789012345678')).toBe(JSON.parse('123456789012345678'));
  });

  test('long leading-zero run in the fraction', () => {
    const s = '0.000000000000000000000001';
    expect(parseV13Number(s)).toBe(JSON.parse(s));
  });

  test('token longer than the asciiToString switch (25+ chars)', () => {
    const s = '-1.234567890123456789e-300';
    expect(parseV13Number(s)).toBe(JSON.parse(s));
  });

  test('every token length from 1 to 26 matches JSON.parse', () => {
    // Walks each arm of v17's fromCharCode length switch, plus the decode()
    // default beyond it.
    for (let len = 1; len <= 26; len++) {
      const s = len === 1 ? '7' : len === 2 ? '42' : '1.' + '3'.repeat(len - 2);
      expect(s).toHaveLength(len);
      expect(Object.is(parseV13Number(s), JSON.parse(s))).toBe(true);
    }
  });

  test('property: random doubles match JSON.parse exactly', () => {
    // JSON.stringify(-0) === '0', so we compare against JSON.parse(s),
    // not the original n — that's the round-trip JSON actually permits.
    fc.assert(
      fc.property(fc.double({ noNaN: true, noDefaultInfinity: true }), (n) => {
        const s = JSON.stringify(n);
        return Object.is(parseV13Number(s), JSON.parse(s));
      }),
      { numRuns: 1000 },
    );
  });

  test('property: random integers match JSON.parse exactly', () => {
    fc.assert(
      fc.property(fc.integer(), (n) => {
        const s = JSON.stringify(n);
        return Object.is(parseV13Number(s), JSON.parse(s));
      }),
      { numRuns: 1000 },
    );
  });

  test('property: arbitrary JSON round-trips through stringify', () => {
    fc.assert(
      fc.property(fc.json(), (json) => {
        const events: unknown[] = [];
        const parser = factory((value) => events.push(value));
        parser.onChunk(encoder.encode(json));
        parser.onDone();
        const parsed = events[events.length - 1];
        return JSON.stringify(parsed) === json;
      }),
      { numRuns: 1000 },
    );
  });
});

// Plan-18 specific: the string-value intern table is direct-mapped, so a slot
// can hold a different value that merely hashes to the same bucket. The
// byte-compare on hit is what keeps that safe, and the byte-length gate has to
// be measured in UTF-8 bytes rather than characters. These exercise both.
describe.each([
  ['v18', jsonOverTimeV18],
  ['v19', jsonOverTimeV19],
])('%s — string-value intern table', (_id, factory) => {
  function parseV18(json: string): unknown {
    const events: unknown[] = [];
    const parser = factory((value) => events.push(value));
    parser.onChunk(encoder.encode(json));
    parser.onDone();
    return events[events.length - 1];
  }

  test('repeated values round-trip (cache hits)', () => {
    const doc = JSON.stringify(Array.from({ length: 500 }, (_, i) => `v${i % 7}`));
    expect(JSON.stringify(parseV18(doc))).toBe(doc);
  });

  test('multi-byte values round-trip on repeat', () => {
    const samples = ['日本語テキスト', 'Ελληνικά', 'Русский', '🚀✨🌍', 'Ñoño façade'];
    const doc = JSON.stringify(Array.from({ length: 500 }, (_, i) => samples[i % samples.length]));
    expect(JSON.stringify(parseV18(doc))).toBe(doc);
  });

  test('values either side of the byte gate round-trip', () => {
    // Gate is 64 UTF-8 bytes. 'é' is 2 bytes, so these straddle it in bytes
    // while looking identical in character count.
    for (const bytes of [63, 64, 65, 66]) {
      const ascii = 'a'.repeat(bytes);
      const multi = 'é'.repeat(Math.floor(bytes / 2));
      for (const v of [ascii, multi]) {
        const doc = JSON.stringify([v, v, v]);
        expect(JSON.stringify(parseV18(doc))).toBe(doc);
      }
    }
  });

  test('distinct values sharing a table slot do not alias', () => {
    // 4096 slots: values are pushed through far more distinct strings than
    // slots, so collisions are guaranteed. Every one must still round-trip.
    const doc = JSON.stringify(Array.from({ length: 20_000 }, (_, i) => `value-number-${i}`));
    expect(JSON.stringify(parseV18(doc))).toBe(doc);
  });

  test('escaped and control-character values round-trip on repeat', () => {
    const doc = JSON.stringify(Array.from({ length: 200 }, () => 'a\tb\nc"d\\e\u0001f'));
    expect(JSON.stringify(parseV18(doc))).toBe(doc);
  });

  test('repeated values share one string object (documented behaviour change)', () => {
    const events: string[] = [];
    const parser = factory((value) => {
      if (typeof value === 'string') events.push(value);
    });
    parser.onChunk(encoder.encode('["repeated","repeated"]'));
    parser.onDone();
    // Not a correctness requirement — strings are immutable — but it is an
    // observable difference from every prior attempt, so it is pinned here.
    expect(events[0]).toBe(events[1]);
  });

  test('low-redundancy input still parses after the table switches off', () => {
    // v19 samples the first 4,096 eligible values and disables the table below
    // a 60% hit rate. This runs well past that window with all-distinct values,
    // so the disable path is exercised and must not change any result.
    const doc = JSON.stringify(Array.from({ length: 10_000 }, (_, i) => `distinct-value-${i}`));
    expect(JSON.stringify(parseV18(doc))).toBe(doc);
  });

  test('values seen before and after the sampling window round-trip', () => {
    const vals = Array.from({ length: 9_000 }, (_, i) => (i % 2 === 0 ? `u${i}` : 'repeated'));
    const doc = JSON.stringify(vals);
    expect(JSON.stringify(parseV18(doc))).toBe(doc);
  });

  test('property: arbitrary JSON round-trips through stringify', () => {
    fc.assert(
      fc.property(fc.json(), (json) => JSON.stringify(parseV18(json)) === json),
      { numRuns: 1000 },
    );
  });

  test('property: arbitrary unicode JSON round-trips', () => {
    fc.assert(
      fc.property(fc.json({ stringUnit: 'binary' }), (json) => JSON.stringify(parseV18(json)) === json),
      { numRuns: 1000 },
    );
  });
});
