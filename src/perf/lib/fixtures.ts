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
