import * as fc from 'fast-check';
import { JsonValue } from 'type-fest';
import { describe, expect, test } from 'vitest';
import { jsonOverTime } from './index.js';

type JsonEvent = [JsonValue, string];

const encoder = new TextEncoder();

describe('jsonOverTime', () => {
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

  describe('null', () => {
    test('parses null', () => {
      expect(parse('null')).toBeNull();
    });
    test('emits a single event with empty path', () => {
      expect(collectEvents('null')).toEqual([[null, '']]);
    });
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
});
