import * as fc from 'fast-check';
import type { JsonValue } from 'type-fest';
import { describe, expect, test } from 'vitest';
import { selectJson, selectValues, type Selector } from './index.js';
const encoder = new TextEncoder();
type Event = [JsonValue, string];

describe('selectJson', () => {
  function collect(json: string, selector: Selector, size = 1, limit?: number): Event[] {
    const events: Event[] = [];
    const parser = selectJson(selector, (value, path) => events.push([value, path]), limit);
    const bytes = encoder.encode(json);
    for (let i = 0; i < bytes.length; i += size) parser.onChunk(bytes.subarray(i, i + size));
    parser.onDone();
    return events;
  }

  test('emits a completed match before the parent closes and supports input buffer reuse', () => {
    const events: Event[] = [];
    const parser = selectJson(['*', 'actor'], (v, p) => events.push([v, p]));
    const first = encoder.encode('[{"actor":{"id":');
    parser.onChunk(first);
    first.fill(0);
    expect(events).toEqual([]);
    parser.onChunk(encoder.encode('1}'));
    expect(events).toEqual([[{ id: 1 }, '0.actor']]);
    parser.onChunk(encoder.encode('},{"other":{"actor":2}},{"actor":null}]'));
    parser.onDone();
    expect(events).toEqual([
      [{ id: 1 }, '0.actor'],
      [null, '2.actor'],
    ]);
    parser.onChunk(encoder.encode('[{"actor":false}]'));
    parser.onDone();
    expect(events.at(-1)).toEqual([false, '0.actor']);
  });

  test('matches literal keys, decodes escapes and ignores lookalikes', () => {
    const json = String.raw`{"a.b":[{"\u0061ctor":"\"}][,🙂\\","actor":"hi"},{"actor":-0}],"a":{"b":[{"actor":0}]}}`;
    const expected = [
      ['"}][,🙂\\', 'a.b.0.actor'],
      ['hi', 'a.b.0.actor'],
      [-0, 'a.b.1.actor'],
    ];
    for (let size = 1; size <= json.length; ++size)
      expect(collect(json, ['a.b', '*', 'actor'], size)).toEqual(expected);
    expect(collect('{"0":1}', ['*'])).toEqual([]);
    expect(collect('[1]', ['0'])).toEqual([]);
    expect(collect('{"":23}', [''])).toEqual([[23, '']]);
  });

  test('a wildcard matches one array level and never expands object keys', () => {
    const json = String.raw`[{"*":1,"price*":2,"price":3},["x",["y"]],{"\u002a":4},null]`;
    for (const size of [1, 65536]) {
      expect(collect(json, ['*', '*'], size)).toStrictEqual([
        ['x', '1.0'],
        [['y'], '1.1'],
      ]);
      expect(collect(json, ['*', 'price*'], size)).toStrictEqual([[2, '0.price*']]);
      expect(collect('{"*":{"id":1}}', ['*', 'id'], size)).toEqual([]);
    }
  });

  test('requires a selector array with string segments or a final pick()', () => {
    // @ts-expect-error A wildcard is a segment, not a complete selector.
    expect(() => collect('[1]', '*')).toThrow(TypeError);
    // @ts-expect-error Symbols are not selector segments.
    expect(() => collect('[1]', [Symbol('*')])).toThrow(TypeError);
  });

  test('matches nested arrays and returns native objects with own special keys', () => {
    const json = '[[],[{},{"items":[{"__proto__":1,"n":-1.2e+3},true,null,["a"]]}]]';
    const items = JSON.parse(json)[1][1].items;
    expect(collect(json, ['*', '*', 'items', '*'])).toStrictEqual(
      items.map((v: JsonValue, i: number) => [v, '1.1.items.' + i]),
    );
  });

  test('ignores brackets and escaped quotes inside a selected container', () => {
    const first = { x: ['}][', 'a"b', '\\', '\\"', '🪴'], y: { z: '}' } };
    const json = JSON.stringify([first, {}]);
    for (let size = 1; size <= json.length; size++) {
      expect(collect(json, ['*'], size)).toStrictEqual([
        [first, '0'],
        [{}, '1'],
      ]);
    }
  });

  test('rejects malformed and incomplete matched slices', () => {
    for (const json of ['[{"a":1,}]', '[[1,2}', '[{"a":true', '[1e,2]', '[{"x":01}]']) {
      expect(() => collect(json, ['*'])).toThrow(SyntaxError);
    }
  });

  test('agrees with native parsing for arbitrary matches and skipped siblings', () => {
    fc.assert(
      fc.property(fc.json(), fc.json(), fc.integer({ min: 1, max: 128 }), (a, b, size) => {
        const json = `[{"skip":${a},"x":${b}},{"x":${a},"other":${b}}]`;
        expect(collect(json, ['*', 'x'], size)).toStrictEqual([
          [JSON.parse(b), '0.x'],
          [JSON.parse(a), '1.x'],
        ]);
        expect(collect(a, [], size)).toStrictEqual([[JSON.parse(a), '']]);
      }),
    );
  });

  test('applies the source limit only to matches, even across internal windows', () => {
    const huge = 'x'.repeat(200_000);
    const json = JSON.stringify({ [huge]: huge, skipped: [huge, { x: huge }], x: '🙂' });
    for (const size of [31, json.length * 2]) {
      expect(collect(json, ['x'], size, 4)).toEqual([['🙂', 'x']]);
      expect(() => collect(json, ['x'], size, 3)).toThrow(RangeError);
      expect(() => collect(json, ['skipped'], size, 32)).toThrow(RangeError);
    }
    expect(collect('123', [], 1, 3)).toEqual([[123, '']]);
    expect(() => collect('123', [], 1, 2)).toThrow(RangeError);
    expect(() => collect('true', [], 1, 0)).toThrow(RangeError);
  });

  test('handles a selected object spanning several internal windows', () => {
    const value = { name: '🍓'.repeat(50000), nested: [{ x: 1 }] };
    expect(collect(JSON.stringify([value]), ['*'], 1_000_000)).toStrictEqual([[value, '0']]);
  });

  test.each([
    '',
    '[',
    '{',
    '[1,]',
    '{"x":1,}',
    '{"x" 2}',
    '{"x":}',
    '{"x":1]',
    '1 2',
    'trux',
    'nul',
    '01',
    '1e+',
    '-.',
    '2.',
    '[-]',
    '[1 2]',
    '"abc',
    '"\\x"',
    '"\\u0abg"',
    '"\n"',
    '{"skip":[0,]}',
  ])('rejects invalid JSON including skipped input %j', (json) => {
    expect(() => collect(json, ['missing'])).toThrow(SyntaxError);
  });

  test('rejects invalid or truncated UTF-8 in ignored strings', () => {
    for (const bytes of [
      [34, 0xc3, 34],
      [34, 0xc3],
    ]) {
      const parser = selectJson(['missing'], () => {});
      expect(() => {
        parser.onChunk(new Uint8Array(bytes));
        parser.onDone();
      }).toThrow();
    }
  });

  test('batches preserve path indexes, missing fields, duplicate keys and escaped spellings', () => {
    const rows = [
      '{"actor":1,"actor":2}',
      String.raw`{"\u0061ctor":"hi","actor":null}`,
      '{"actor":{"actor":3}}',
      '{"note":"actor","nested":{"actor":4}}',
      '["actor"]',
      'false',
      'null',
      '{"actor":-0}',
    ];
    for (const row of rows) {
      const json = '[' + ['{"actor":0}', '{"actor":1}', row, ...Array(250).fill('{"actor":42}')].join(',') + ']';
      expect(collect(json, ['*', 'actor'], 65536)).toStrictEqual(collect(json, ['*', 'actor'], 11));
    }
  });

  test('mixed arrays across windows match native values and keep indexes for missing fields', () => {
    const rows = Array.from({ length: 6000 }, (_, i) => (i % 7 === 0 ? null : { x: i, y: [i, '🪴'] }));
    const json = JSON.stringify({ nested: [{ rows }, { rows }] });
    const expected = [0, 1].flatMap((n) => rows.flatMap((r, i) => (r ? [[r.x, `nested.${n}.rows.${i}.x`]] : [])));
    for (const size of [997, 4096, 65536, 1000000]) {
      expect(collect(json, ['nested', '*', 'rows', '*', 'x'], size)).toStrictEqual(expected);
    }
  });

  test('objects with special keys and primitive rows use only own object properties', () => {
    for (const key of ['__proto__', 'constructor', 'toString', 'length', '0', 'a/b', 'a.b', '💡']) {
      const json = JSON.stringify(Array.from({ length: 150 }, (_, i) => [{ [key]: i }, [], {}, 'hi', null]).flat());
      expect(collect(json, ['*', key], 65536)).toStrictEqual(collect(json, ['*', key], 19));
    }
  });

  test('counts literal keys across batches with mixed whitespace and repeated names', () => {
    const key = 'a.b';
    const row = '{"aXb":1,"a.b" \r\n\t : "a.b","note":"a.b"}';
    const duplicate = '{"a.b"\t:2,"a.b"\n   :3}';
    const rows = Array<string>(5000).fill(row);
    rows[4000] = duplicate;
    const json = '[' + rows.join(',') + ']';
    const expected = rows.flatMap((_, i) => (i === 4000 ? [2, 3] : [key]).map((v) => [v, i + '.a.b']));
    for (const size of [4096, 65536]) {
      expect(collect(json, ['*', key], size)).toStrictEqual(expected);
    }
  });

  test('skips only valid indentation outside strings, including across windows', () => {
    const spaces = ' '.repeat(65536);
    expect(collect('[\n' + spaces + '{"x":"   "}]', ['*', 'x'], 65536)).toEqual([['   ', '0.x']]);
    for (const c of ['\f', '\v', '\u00a0']) {
      expect(() => collect('[\n' + spaces + c + '1]', ['*'], 65536)).toThrow(SyntaxError);
    }
  });

  test('a false separator inside a string or a nested object cannot consume input', () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ id: i, s: '}, {', children: [{ id: i }, { id: i + 1 }] }));
    const json = JSON.stringify(rows);
    const expected = rows.map((v, i) => [v, String(i)]);
    expect(collect(json, ['*'], 65536)).toStrictEqual(expected);
    expect(collect(json, ['*'], 2048)).toStrictEqual(expected);
    const strings = Array(256).fill('a,b,c');
    expect(collect(JSON.stringify(strings), ['*'], 1500)).toEqual(strings.map((v, i) => [v, String(i)]));
  });

  test('applies limits equally to batched and split input and catches trailing errors', () => {
    const items = '0,'.repeat(1500);
    for (const size of [1, 65536]) {
      expect(() => collect('[' + items + '12345,6]', ['*'], size, 4)).toThrow(RangeError);
      for (const tail of ['1,]', 'x,2]', '2', '3]true', '[1},4]']) {
        expect(() => collect('[' + items + tail, ['*'], size)).toThrow(SyntaxError);
      }
    }
  });

  test('does not replay a batch if the listener throws SyntaxError', () => {
    let calls = 0;
    const error = new SyntaxError('listener');
    const parser = selectJson(['*'], () => {
      if (++calls === 3) throw error;
    });
    expect(() => parser.onChunk(encoder.encode(JSON.stringify(Array(2000).fill(0))))).toThrow(error);
    expect(calls).toBe(3);
  });

  test('long matches and skipped keys in one-byte chunks', () => {
    const text = '中'.repeat(5000);
    expect(collect(JSON.stringify({ [text]: true, x: text }), ['x'])).toEqual([[text, 'x']]);
  });

  test('random array selections agree across batch and token boundaries', () => {
    fc.assert(
      fc.property(
        fc.array(fc.jsonValue(), { minLength: 1, maxLength: 8 }),
        fc.integer({ min: 1024, max: 8192 }),
        (values, size) => {
          const rows = Array.from({ length: 80 }, (_, i) => ({ x: values[i % values.length], i }));
          const json = JSON.stringify(rows);
          const native = JSON.parse(json);
          expect(collect(json, ['*'], size)).toStrictEqual(native.map((row: JsonValue, i: number) => [row, String(i)]));
          expect(collect(json, ['*', 'x'], size)).toStrictEqual(
            native.map((row: { x: JsonValue }, i: number) => [row.x, i + '.x']),
          );
        },
      ),
      { numRuns: 25 },
    );
  });
});

describe('selectValues', () => {
  function collect(json: string, selector: Selector, size: number) {
    const values: JsonValue[] = [];
    const parser = selectValues(selector, (...args) => {
      if (args.length !== 1) throw new Error('Expected only the selected value');
      values.push(args[0]);
    });
    const bytes = encoder.encode(json);
    for (let i = 0; i < bytes.length; i += size) parser.onChunk(bytes.subarray(i, i + size));
    parser.onDone();
    return values;
  }

  test('skips paths for scalar matches and native batches at any depth', () => {
    const rows = Array.from({ length: 1000 }, (_, i) => (i % 7 ? { x: [i, '🪴'] } : {}));
    const json = JSON.stringify({ items: [rows, rows] });
    for (const size of [1, 4096, 65536]) {
      expect(collect(json, ['items', '*', '*'], size)).toStrictEqual([...rows, ...rows]);
      const values = rows.flatMap((r) => (r.x ? [r.x] : []));
      expect(collect(json, ['items', '*', '*', 'x'], size)).toStrictEqual([...values, ...values]);
    }
  });

  test('retains duplicate and escaped keys, null, signed zero and nested arrays', () => {
    const row = String.raw`{"x":null,"x":-0,"\u0078":[1],"other":{"x":2}}`;
    const json = '[' + Array(100).fill(row).join(',') + ']';
    expect(collect(json, ['*', 'x'], 65536)).toStrictEqual(Array.from({ length: 100 }, () => [null, -0, [1]]).flat());
  });

  test('rechecks duplicates after ambiguous windows and across parser reuse', () => {
    const ambiguous = encoder.encode('{"x":1,"x":2,"child":{"x":3}},'.repeat(100));
    const plain = encoder.encode('{"x":4},'.repeat(100));
    const expected: number[] = [];
    const values: JsonValue[] = [];
    const parser = selectValues(['*', 'x'], (v) => values.push(v));
    for (const order of ['AAAAPPPPPPPA', 'PPPAPPA']) {
      parser.onChunk(encoder.encode('['));
      for (const kind of order) {
        parser.onChunk(kind === 'A' ? ambiguous : plain);
        for (let i = 0; i < 100; i++) {
          if (kind === 'A') expected.push(1, 2);
          else expected.push(4);
        }
      }
      parser.onChunk(encoder.encode('{}]'));
      parser.onDone();
    }
    expect(values).toStrictEqual(expected);
  });

  test('validates input, applies the match limit and resets after a complete document', () => {
    const values: JsonValue[] = [];
    const parser = selectValues([], (v) => values.push(v), 3);
    parser.onChunk(encoder.encode('123'));
    parser.onDone();
    parser.onChunk(encoder.encode('[0]'));
    parser.onDone();
    expect(values).toStrictEqual([123, [0]]);
    expect(() => parser.onChunk(encoder.encode('1234'))).toThrow(RangeError);
    expect(() => collect('[1,', ['*'], 1)).toThrow(SyntaxError);
    expect(() => collect('[1,{"bad":}]', ['*'], 512)).toThrow(SyntaxError);
  });

  test('preserves path arguments for selectJson listeners with a default parameter', () => {
    const paths: string[] = [];
    const parser = selectJson(['*'], (_v, path = 'missing') => paths.push(path));
    parser.onChunk(encoder.encode('[null,true]'));
    parser.onDone();
    expect(paths).toEqual(['0', '1']);
  });
});

describe('incremental keys and literals', () => {
  test('matches exact keys and escaped equivalents with split separators and repeated keys', () => {
    const bytes = encoder.encode(
      '{"ix":true,"i":false,"id2":1,"id":true,"\\u0069d": false,"id" \t:\nnull,"id":  -0,"id": "ok"}',
    );
    for (let i = 0; i <= bytes.length; i++) {
      const events: Event[] = [];
      const parser = selectJson(['id'], (value, path) => events.push([value, path]));
      parser.onChunk(bytes.subarray(0, i));
      parser.onChunk(bytes.subarray(i));
      parser.onDone();
      expect(events).toStrictEqual([true, false, null, -0, 'ok'].map((value) => [value, 'id']));
    }
  });

  test('delivers literals as soon as validated, respecting the source limit', () => {
    for (const literal of ['true', 'false', 'null']) {
      const values: JsonValue[] = [];
      const parser = selectValues([], (v) => values.push(v), { maxChars: literal.length, maxWindowBytes: 1 });
      parser.onChunk(encoder.encode(literal.slice(0, -1)));
      expect(values).toHaveLength(0);
      parser.onChunk(encoder.encode(literal.slice(-1)));
      expect(values).toStrictEqual([JSON.parse(literal)]);
      parser.onDone();
      const limited = selectValues([], (v) => values.push(v), literal.length - 1);
      expect(() => limited.onChunk(encoder.encode(literal))).toThrow(RangeError);
      expect(() => parser.onChunk(encoder.encode(literal.slice(0, -1) + 'X'))).toThrow(SyntaxError);
      expect(values).toHaveLength(1);
    }
  });
});

describe('incremental numbers', () => {
  test('preserves rounding, signed zero and exponent extremes across every byte boundary', () => {
    const numbers = [
      '-0',
      '-0.0E+10',
      '0.025e-003',
      '123456789012345678901234567890',
      '-1.2e+35',
      '5e-324',
      '-1e-999',
      '1.7976931348623157e308',
      '1e400',
      '9007199254740993',
    ];
    for (const raw of numbers) {
      const values: JsonValue[] = [];
      const parser = selectValues([], (value) => values.push(value), raw.length);
      const bytes = encoder.encode(raw);
      for (let i = 0; i <= bytes.length; i++) {
        parser.onChunk(bytes.subarray(0, i));
        parser.onChunk(bytes.subarray(i));
        expect(values).toHaveLength(0);
        parser.onDone();
        expect(values.pop()).toBe(JSON.parse(raw));
      }
    }
    const values: JsonValue[] = [];
    const json = '[' + numbers.join(',') + ']';
    const parser = selectValues(['*'], (v) => values.push(v), { maxWindowBytes: 3 });
    parser.onChunk(encoder.encode(json));
    parser.onDone();
    expect(values).toStrictEqual(JSON.parse(json));
  });

  test('rejects invalid number syntax in selected and skipped arrays', () => {
    for (const invalid of ['00', '-01', '+1', '0x1', '1.', '.02', '1.e2', '10E', '2e-', '2E+.1', '1e02e3', '--1']) {
      const bytes = encoder.encode('[1234,-0.25,2E-3,' + invalid + ',45]');
      for (const selector of [['*'], ['missing']] as const) {
        for (const maxWindowBytes of [1, 2, 7, 64]) {
          const parser = selectValues(selector, () => {}, { maxWindowBytes });
          expect(() => {
            parser.onChunk(bytes);
            parser.onDone();
          }).toThrow(SyntaxError);
        }
      }
    }
  });
});

describe('skipped array items', () => {
  test('resumes at escapes, containers, whitespace, window boundaries and the repetition limit', () => {
    const items = ['-0', '12345', '0.25', '3.0e-10', '-7E+12', 'true', 'false', 'null', '"🍎,[]"'];
    const run = Array.from({ length: 300 }, (_, i) => items[i % items.length]).join(', \n\t');
    const skipped = '[' + run + ', "x\\"y", {}, [1,2,3], ' + run + ' ]';
    const bytes = encoder.encode('{"skip":' + skipped + ',"result":1,"extra":' + skipped + ',"result":2}');
    for (const maxWindowBytes of [1, 5, 31, 128, 1024, 65536]) {
      const events: Event[] = [];
      const parser = selectJson(['result'], (v, path) => events.push([v, path]), { maxChars: 1, maxWindowBytes });
      parser.onChunk(bytes);
      parser.onDone();
      expect(events).toStrictEqual([
        [1, 'result'],
        [2, 'result'],
      ]);
    }
  });

  test('requires valid separators and values even if a window ends just after a comma', () => {
    for (const bad of [']', ',0]', '1 2]', '\u00a02]', '"a\u0000b",2]', 'falsee,1]', '"\\q",2]', '1e,1]', '']) {
      const prefix = '[' + '0,'.repeat(256);
      for (const parts of [[prefix, bad], [prefix + bad]]) {
        const parser = selectValues(['unmatched'], () => {});
        expect(() => {
          for (const text of parts) parser.onChunk(encoder.encode(text));
          parser.onDone();
        }).toThrow(SyntaxError);
      }
    }
  });

  test('counts primitive positions in arrays on the selected path', () => {
    const events: Event[] = [];
    const parser = selectJson(['*', 'id'], (v, path) => events.push([v, path]));
    parser.onChunk(encoder.encode('[' + '1,null,"str",true,'.repeat(140) + '{"id":42}]'));
    parser.onDone();
    expect(events).toStrictEqual([[42, '560.id']]);
  });
});

describe('short windows of selected items', () => {
  test('keeps nested arrays, quoted commas, escapes and index paths intact', () => {
    const group = [true, null, 1.2e-20, false, -1, 'x,y],', ',[', '🍓', 'a"b', 'c\\d', [1, 2], { id: 3 }];
    const rows = [Array<number>(140).fill(0), Array.from({ length: 20 }, () => group).flat(), [1, 2]];
    const bytes = encoder.encode(JSON.stringify({ rows }));
    const expected = rows.flatMap((row, i) => row.map((v, j) => [v, 'rows.' + i + '.' + j]));
    for (const maxWindowBytes of [63, 64, 65, 128, 255, 256, 511, 512]) {
      const events: Event[] = [];
      const parser = selectJson(['rows', '*', '*'], (v, path) => events.push([v, path]), { maxWindowBytes });
      parser.onChunk(bytes);
      parser.onDone();
      expect(events).toStrictEqual(expected);
    }
  });

  test('validates the remainder after a run and respects per-match limits', () => {
    const prefix = '[' + '0,'.repeat(40);
    for (const invalid of ['01,2]', '1e+,3]', 'false,null,]', '"a\\x",4]', '1 2,3]']) {
      const parser = selectValues(['*'], () => {});
      expect(() => parser.onChunk(encoder.encode(prefix + invalid))).toThrow(SyntaxError);
    }
    const limited = selectValues(['*'], () => {}, { maxWindowBytes: 128, maxChars: 2 });
    expect(() => limited.onChunk(encoder.encode(prefix + '123,4]'))).toThrow(RangeError);
  });

  test('delivers before the array closes and never retries a throwing listener', () => {
    const values: JsonValue[] = [];
    const error = new SyntaxError('stop');
    const parser = selectValues(['*'], (v) => {
      values.push(v);
      if (values.length === 44) throw error;
    });
    parser.onChunk(encoder.encode('[' + '1,'.repeat(40)));
    expect(values).toHaveLength(40);
    expect(() => parser.onChunk(encoder.encode('2,'.repeat(60)))).toThrow(error);
    expect(values.slice(40)).toStrictEqual([2, 2, 2, 2]);
  });
});

describe('split array elements', () => {
  const prefix = '{"items":[' + '{"id":0},'.repeat(80);
  const tail = ',{"id":2}'.repeat(80) + ']}';

  test('treats repeated opening brackets as hints across changing array depths', () => {
    const rows = Array.from({ length: 150 }, (_, i) => {
      let value: JsonValue = [i, ',[[', [[i, i + 1], [i + 2]]];
      for (let j = 0; j < i % 10; j++) value = [value, [i]];
      return value;
    });
    const bytes = encoder.encode(JSON.stringify(rows));
    for (const maxWindowBytes of [512, 1009, 65536]) {
      const events: Event[] = [];
      const parser = selectJson(['*'], (v, path) => events.push([v, path]), { maxWindowBytes });
      parser.onChunk(bytes);
      parser.onDone();
      expect(events).toStrictEqual(rows.map((row, i) => [row, String(i)]));
    }
  });

  test('keeps fragmented input intact across batch success, fallback and parser reuse', () => {
    const events: Event[] = [];
    const parser = selectJson(['items', '*'], (value, path) => events.push([value, path]));
    const nested = Array.from({ length: 300 }, (_, id) => ({ id }));
    for (const length of [30, 31, 32, 33, 1054, 1055, 1056, 2112]) {
      const text = 'a'.repeat(length);
      for (const fallback of [true, false]) {
        events.length = 0;
        parser.onChunk(encoder.encode(prefix + '{"id":1,"text":"'));
        for (const c of text) parser.onChunk(encoder.encode(c));
        // The last candidate separator is inside the nested array unless
        // more top-level items follow it.
        parser.onChunk(encoder.encode('","nested":' + JSON.stringify(nested) + '}' + (fallback ? ']}' : tail)));
        parser.onDone();
        expect(events[80]).toStrictEqual([{ id: 1, text, nested }, 'items.80']);
        expect(events).toHaveLength(fallback ? 81 : 161);
      }
    }
  });

  test('tracks odd and even backslashes across every byte boundary of a selected container', () => {
    const strings = Array.from({ length: 8 }, (_, i) => '\\'.repeat(i) + '"}][🍓' + '\\'.repeat(i));
    const row = { strings, after: [{ ok: true }] };
    const bytes = encoder.encode(JSON.stringify([row, 42]));
    for (let i = 1; i < bytes.length; i++) {
      const values: JsonValue[] = [];
      const parser = selectValues(['*'], (v) => values.push(v));
      parser.onChunk(bytes.subarray(0, i));
      parser.onChunk(bytes.subarray(i));
      parser.onDone();
      expect(values).toStrictEqual([row, 42]);
    }
  });

  test('delivers a selected string at its closing quote across every byte boundary', () => {
    const value = '🍓' + '\\'.repeat(4) + '"}][\n' + '\\'.repeat(3);
    const raw = JSON.stringify(value).replace('\\n', '\\u000a');
    const bytes = encoder.encode('[' + raw);
    for (let i = 1; i < bytes.length; i++) {
      const events: Event[] = [];
      const parser = selectJson(['*'], (v, path) => events.push([v, path]), raw.length);
      parser.onChunk(bytes.subarray(0, i));
      expect(events).toHaveLength(0);
      parser.onChunk(bytes.subarray(i));
      expect(events).toStrictEqual([[value, '0']]);
      parser.onChunk(encoder.encode(',"",[],2]'));
      parser.onDone();
      expect(events.slice(1)).toStrictEqual([
        ['', '1'],
        [[], '2'],
        [2, '3'],
      ]);
    }
  });

  test('rejects malformed and unfinished selected strings before delivery', () => {
    for (const raw of ['"\\u0X00"', '"bad\nline"', '"\\q"', '"\u0000"', '"\\', '"\\"', '"\\u12']) {
      for (const maxWindowBytes of [1, 2, 64]) {
        const values: JsonValue[] = [];
        const parser = selectValues([], (v) => values.push(v), { maxWindowBytes });
        expect(() => {
          parser.onChunk(encoder.encode(raw));
          parser.onDone();
        }).toThrow(SyntaxError);
        expect(values).toHaveLength(0);
      }
    }
  });

  test('validates control characters and escapes when resuming keys and skipped strings', () => {
    const pad = 'x'.repeat(128);
    for (const start of ['{"', '{"skip":"']) {
      for (const invalid of [...Array.from({ length: 32 }, (_, i) => String.fromCharCode(i)), '\\q', '\\u0X00']) {
        const parser = selectValues(['wanted'], () => {});
        parser.onChunk(encoder.encode(start));
        expect(() => parser.onChunk(encoder.encode(pad + invalid + pad))).toThrow(SyntaxError);
      }
    }
    const key = pad + pad + '"';
    const events: Event[] = [];
    const parser = selectJson([key], (value, path) => events.push([value, path]));
    for (const chunk of ['{"skip":"', pad, pad + '\\"","', pad, pad + '\\u0022":42}' + ' '.repeat(64)]) {
      parser.onChunk(encoder.encode(chunk));
    }
    parser.onDone();
    expect(events).toStrictEqual([[42, key]]);
  });

  test('never emits containers with malformed strings, even in one-byte chunks', () => {
    for (const value of ['\\u0X00', 'bad\nline', '\\q', '\u0000']) {
      const values: JsonValue[] = [];
      const parser = selectValues(['*'], (v) => values.push(v));
      expect(() => {
        for (const byte of encoder.encode('[{"s":"' + value + '"}]')) parser.onChunk(Uint8Array.of(byte));
        parser.onDone();
      }).toThrow(SyntaxError);
      expect(values).toHaveLength(0);
    }
  });

  test('preserves indexes and delivery when the next batch starts inside a string escape', () => {
    const events: Event[] = [];
    const parser = selectJson(['items', '*'], (v, path) => events.push([v, path]));
    parser.onChunk(encoder.encode(prefix + '{"id":1,"nested":[{"s":"\\u00'));
    expect(events).toHaveLength(80);
    parser.onChunk(encoder.encode('22}["}]}' + tail));
    expect(events).toHaveLength(161);
    expect(events[80]).toStrictEqual([{ id: 1, nested: [{ s: '"}[' }] }, 'items.80']);
    expect(events.at(-1)).toStrictEqual([{ id: 2 }, 'items.160']);
    parser.onDone();
  });

  test('falls back without losing the prefix if the last separator is nested', () => {
    const items = Array.from({ length: 100 }, (_, id) => ({ id }));
    const events: JsonValue[] = [];
    const parser = selectValues(['items', '*'], (v) => events.push(v));
    parser.onChunk(encoder.encode(prefix + '{"id":1,"nested":['));
    parser.onChunk(encoder.encode(JSON.stringify(items).slice(1) + '}]}'));
    parser.onDone();
    expect(events).toHaveLength(81);
    expect(events.at(-1)).toStrictEqual({ id: 1, nested: items });
  });

  test('a resumed match cannot exceed the source limit or hide invalid JSON', () => {
    for (const [value, error] of [
      ['a'.repeat(1000), RangeError],
      ['\\q', SyntaxError],
    ] as const) {
      const parser = selectValues(['items', '*'], () => {}, 900);
      parser.onChunk(encoder.encode(prefix + '{"id":1,"s":"'));
      expect(() => parser.onChunk(encoder.encode(value + '"}' + tail))).toThrow(error);
    }
  });

  test('does not retry when a listener rejects the resumed row', () => {
    let n = 0;
    const error = new SyntaxError('consumer');
    const parser = selectValues(['items', '*'], () => {
      if (++n === 81) throw error;
    });
    parser.onChunk(encoder.encode(prefix + '{"id":'));
    expect(() => parser.onChunk(encoder.encode('1}' + tail))).toThrow(error);
    expect(n).toBe(81);
  });
});
