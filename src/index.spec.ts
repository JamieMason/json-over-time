import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { EACH, selectJson, selectValues, type JsonEvent, type JsonValue, type Selector } from './index.js';

const encoder = new TextEncoder();

function collectEvents(json: string, selector: Selector = [], chunkSize = 65536): JsonEvent[] {
  const events: JsonEvent[] = [];
  const parser = selectJson(selector, (value, path) => events.push([value, path]));
  const bytes = encoder.encode(json);
  for (let i = 0; i < bytes.length; i += chunkSize) parser.onChunk(bytes.subarray(i, i + chunkSize));
  parser.onDone();
  return events;
}

function parseChunked(json: string, chunkSize = 1): JsonValue {
  const events = collectEvents(json, [], chunkSize);
  expect(events).toHaveLength(1);
  return events[0]![0];
}

function parse(json: string): JsonValue {
  return parseChunked(json, 65536);
}

describe('root values', () => {
  test('round-trips arbitrary JSON including Unicode across chunk boundaries', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.json(), fc.json({ stringUnit: 'binary' })),
        fc.integer({ min: 1, max: 128 }),
        (json, size) => {
          expect(parseChunked(json, size)).toStrictEqual(JSON.parse(json));
        },
      ),
      { numRuns: 1000 },
    );
  });

  test('preserves a leading U+FEFF inside keys and string values', () => {
    const json = '{"\uFEFFkey":"\uFEFFvalue","key":"value"}';
    expect(JSON.stringify(parseChunked(json))).toBe(json);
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
      const events = collectEvents('[1,2,3]', [EACH]);
      expect(events).toContainEqual([1, '0']);
      expect(events).toContainEqual([2, '1']);
      expect(events).toContainEqual([3, '2']);
    });
    test('root array empty path', () => {
      const events = collectEvents('[1,2,3]');
      expect(events[events.length - 1]).toEqual([[1, 2, 3], '']);
    });
    test('root object keys', () => {
      const json = '{"a":1,"b":2}';
      expect(collectEvents(json, ['a'])).toStrictEqual([[1, 'a']]);
      expect(collectEvents(json, ['b'])).toStrictEqual([[2, 'b']]);
    });
    test('nested object dots', () => {
      const events = collectEvents('{"a":{"b":1}}', ['a', 'b']);
      expect(events).toContainEqual([1, 'a.b']);
    });
    test('nested array dots', () => {
      const events = collectEvents('[[1,2]]', [EACH, EACH]);
      expect(events).toContainEqual([1, '0.0']);
      expect(events).toContainEqual([2, '0.1']);
    });
    test('object array combined', () => {
      const events = collectEvents('{"items":[10,20]}', ['items', EACH]);
      expect(events).toContainEqual([10, 'items.0']);
      expect(events).toContainEqual([20, 'items.1']);
    });
    test('deeply nested', () => {
      const events = collectEvents('{"a":{"b":{"c":42}}}', ['a', 'b', 'c']);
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
      const parser = selectJson([], () => {});
      expect(() => {
        parser.onChunk(bytes);
        parser.onDone();
      }).toThrow();
    });
  });
});

test.each([
  '-0',
  '-0.0',
  '9007199254740993',
  '12345678901234567',
  '1e308',
  '1e-308',
  '5e-324',
  '1e22',
  '1e23',
  '1.234567890123456',
  '1.2345678901234567',
  '1e309',
  '1e-330',
  '0.1',
  '1.7976931348623157e308',
  '123456789012345678',
  '0.000000000000000000000001',
  '-1.234567890123456789e-300',
])('matches JSON.parse for %s', (number) => {
  expect(parseChunked(number)).toBe(JSON.parse(number));
});

test('round-trips arbitrary doubles and integers exactly', () => {
  fc.assert(
    fc.property(fc.oneof(fc.double({ noNaN: true, noDefaultInfinity: true }), fc.integer()), (value) => {
      const json = JSON.stringify(value);
      return Object.is(parse(json), JSON.parse(json));
    }),
    { numRuns: 1000 },
  );
});

test('streams repeated, distinct and long strings without truncation', () => {
  const values = Array.from({ length: 10_000 }, (_, i) => (i % 2 === 0 ? String(i) : 'Ελληνικά'));
  values.push('a'.repeat(65537), '日'.repeat(30000));
  const seen: JsonValue[] = [];
  const parser = selectValues([EACH], (value) => seen.push(value));
  const input = encoder.encode(JSON.stringify(values));
  for (let i = 0; i < input.length; i += 511) parser.onChunk(input.subarray(i, i + 511));
  parser.onDone();
  expect(seen).toStrictEqual(values);
});
