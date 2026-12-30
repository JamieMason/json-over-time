import { readFileSync } from 'fs';

const largeFilePath = new URL('../../../fixtures/large-file.json', import.meta.url);
const largeFileJson = readFileSync(largeFilePath, 'utf8');

function makeNumberHeavy(): string {
  // ~200k floats in a flat array — exercises NUM_* states + Number() decode.
  const arr: number[] = new Array(200_000);
  let seed = 0x12345678;
  for (let i = 0; i < arr.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    arr[i] = (seed / 0x7fffffff) * (i % 7 === 0 ? 1e6 : 1) - (i % 11 === 0 ? 0.5 : 0);
  }
  return JSON.stringify(arr);
}

function makeDeeplyNested(): string {
  // Many objects nested 20 deep, repeated — exercises stack push/pop + path build.
  const inner = (depth: number): unknown => {
    if (depth === 0) return { leaf: true, n: 42 };
    return { d: depth, child: inner(depth - 1), peer: depth * 2 };
  };
  const docs: unknown[] = [];
  for (let i = 0; i < 2000; i++) docs.push(inner(20));
  return JSON.stringify(docs);
}

function makeNonAscii(): string {
  // Strings rich in multi-byte UTF-8 — exercises STR_UTF8 path.
  const samples = [
    '日本語テキストのサンプル文字列',
    'Ελληνικά γράμματα και σύμβολα',
    'Русский текст для тестирования',
    'مرحبا بالعالم — اختبار يونيكود',
    '한국어 문자열 처리 성능 측정',
    '🚀✨🌍🔥💡 emoji-heavy content 🎉🌈',
    'Ñoño jalapeño façade — Latin extended',
  ];
  const arr: string[] = new Array(50_000);
  for (let i = 0; i < arr.length; i++) arr[i] = samples[i % samples.length]!;
  return JSON.stringify(arr);
}

export interface Fixture {
  name: string;
  bytes: Uint8Array;
  json: string;
}

const enc = new TextEncoder();

export const fixtures: Fixture[] = [
  { name: 'string-heavy', json: largeFileJson, bytes: enc.encode(largeFileJson) },
  (() => {
    const j = makeNumberHeavy();
    return { name: 'number-heavy', json: j, bytes: enc.encode(j) };
  })(),
  (() => {
    const j = makeDeeplyNested();
    return { name: 'deeply-nested', json: j, bytes: enc.encode(j) };
  })(),
  (() => {
    const j = makeNonAscii();
    return { name: 'non-ascii', json: j, bytes: enc.encode(j) };
  })(),
];

export function getFixture(name: string): Fixture {
  const f = fixtures.find((x) => x.name === name);
  if (!f) throw new Error(`Unknown fixture: ${name}. Known: ${fixtures.map((x) => x.name).join(', ')}`);
  return f;
}

export function getSelectionFixture(name: string) {
  let json: string;
  if (name === 'scan-floats' || name === 'scan-mixed') {
    // Each skipped array exceeds a default window, so a native batch
    // of whole records cannot hide the cost of reaching the ID.
    const data =
      name === 'scan-floats'
        ? Array.from({ length: 10_000 }, (_, i) => Math.sin(i))
        : Array.from({ length: 4000 }, () => [null, true, -0.35, false, 'a,b', 1e-8]).flat();
    json = JSON.stringify(Array.from({ length: 20 }, (_, id) => ({ data, id })));
  } else if (name === 'scan-keys') {
    // Both levels contain the requested key. The parser must distinguish them.
    json = JSON.stringify(
      Array.from({ length: 50_000 }, (_, id) => ({
        kind: 'abc',
        id,
        active: id % 2 === 0,
        nested: { id: id + 1, extra: 5555 },
      })),
    );
  } else if (name === 'scan-literals') {
    json = '[' + 'true,null,false,'.repeat(80_000) + 'true]';
  } else if (name === 'scan-strings') {
    json = JSON.stringify(Array.from({ length: 200_000 }, (_, i) => 'a,' + (i % 10_000)));
  } else if (name === 'scan-arrays') {
    // The same comma and opening bracket separate inner and outer arrays.
    json = '[' + '[[0,1,2],[3,4,5],[6,7,8]],'.repeat(40_000) + '[]]';
  } else if (name === 'split-64k') {
    // Each selected string spans more than 500 reads at 128 bytes per chunk.
    const text = 'a'.repeat(65536);
    json = JSON.stringify(Array.from({ length: 128 }, (_, id) => ({ id, text })));
  } else if (name.startsWith('split-')) {
    // The long fields each occupy 90,000 bytes inside the JSON quotes.
    const short = name === 'split-short';
    const text = name === 'split-escaped' ? ('a'.repeat(994) + '"\\\n').repeat(90) : 'a'.repeat(short ? 95 : 90_000);
    json = JSON.stringify(Array.from({ length: short ? 65_536 : 90 }, (_, id) => ({ id, text })));
  } else if (name.startsWith('utf8-')) {
    // Both strings occupy 36 UTF-8 bytes. Keep record boundaries identical.
    const ascii = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const unicode = '🪴日本é'.repeat(3);
    json = JSON.stringify(
      Array.from({ length: 4096 }, (_, id) => ({
        id,
        text: name === 'utf8-unicode' || (name === 'utf8-mixed' && id % 8 === 0) ? unicode : ascii,
      })),
    );
  } else if (name === 'nested-once') {
    // The first row is always scanned individually. Put a nested key in
    // the second row to force a fallback in the first native batch.
    json =
      '[\n  {"payload":0},\n  {\n    "payload":1,"child":{"payload":2}},' + getFixture('string-heavy').json.slice(1);
  } else if (name === 'compact') {
    json = JSON.stringify(
      Array.from({ length: 100_000 }, (_, id) => ({ id, actor: id + 10, repo: id + 20, payload: false })),
    );
  } else if (name === 'short-key' || name === 'matching-value') {
    const value = name === 'short-key' ? 'y' : 'x';
    json = JSON.stringify(Array.from({ length: 100_000 }, (_, x) => ({ x, value, other: x, name: 'abcdef' })));
  } else return getFixture(name);
  return { bytes: enc.encode(json), json };
}
