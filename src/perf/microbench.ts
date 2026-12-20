// Isolated component micro-benches. Each loop measures one parser
// component in isolation so its cost can be expressed as a % of
// whole-pipeline wall time, independent of bench noise.

import type { JsonValue } from 'type-fest';

const SHARED_DECODER = new TextDecoder('utf-8', { fatal: true });

function bench(name: string, iters: number, fn: () => void): { name: string; nsPerOp: number; opsPerSec: number } {
  // Warm-up
  for (let i = 0; i < Math.min(iters, 1000); i++) fn();
  const start = process.hrtime.bigint();
  for (let i = 0; i < iters; i++) fn();
  const end = process.hrtime.bigint();
  const elapsedNs = Number(end - start);
  const nsPerOp = elapsedNs / iters;
  const opsPerSec = 1e9 / nsPerOp;
  return { name, nsPerOp, opsPerSec };
}

// 1. emit-only — calls a noop listener N times. Measures the floor cost
//    of the emit dispatch itself (call site + IC + return).
const noopNoPath = () => {};
const noopWithPath = (_v: JsonValue, _p: string) => {};
const sampleValue = { n: 42, s: 'hello' };
const samplePath = 'a.b.c';

const r1 = bench('emit-only (0-arg)', 5_000_000, () => noopNoPath());
const r2 = bench('emit-only (2-arg)', 5_000_000, () => noopWithPath(sampleValue, samplePath));

// 2. childPath-only — template literal `${parent}.${key}` build.
const parents = ['', 'a', 'a.b', 'actor.login', 'payload.commits.0.author'];
const keys = ['x', 'login', 'sha', 'message', '0', '42', 'created_at'];
let pi = 0,
  ki = 0;
const r3 = bench('childPath template', 5_000_000, () => {
  const p = parents[pi++ & 3]!;
  const k = keys[ki++ & 7]!;
  // eslint-disable-next-line @typescript-eslint/no-unused-expressions
  p ? `${p}.${k}` : k;
});

// 3. TextDecoder.decode — short ASCII slices typical of GitHub events.
const buf = new TextEncoder().encode('"hello world this is a typical-ish url-shaped string for github events"');
const r4 = bench('TextDecoder.decode (short ASCII)', 1_000_000, () => {
  SHARED_DECODER.decode(buf.subarray(1, 60));
});

// 4. Frame pool acquire/release — what v10 already does, isolated.
interface Frame {
  isArray: boolean;
  value: Record<string, unknown> | unknown[];
  path: string;
  key: string;
}
const pool: Frame[] = new Array(64);
let poolTop = -1;
function acquire(): Frame {
  if (poolTop >= 0) return pool[poolTop--]!;
  return { isArray: false, value: Object.create(null) as Record<string, unknown>, path: '', key: '' };
}
function release(f: Frame): void {
  pool[++poolTop] = f;
}
// Pre-warm pool
for (let i = 0; i < 32; i++) release(acquire());
const r5 = bench('frame acquire+release', 5_000_000, () => {
  const f = acquire();
  f.isArray = false;
  f.value = sampleValue;
  f.path = 'a.b';
  f.key = 'c';
  release(f);
});

// 5. Number(decode(buf)) — what completeNumber does today.
// 8-entry sample so `& 7` indexing wraps cleanly without undefined slots.
const numStrs = ['12345', '3.14159', '-1.5e10', '0', '99999999', '1.5', '-7', '6.28e2'];
const numBufs = numStrs.map((s) => new TextEncoder().encode(s));
let ni = 0;
const r6 = bench('Number(TextDecoder.decode(numBuf))', 1_000_000, () => {
  const b = numBufs[ni++ & 7]!;
  Number(SHARED_DECODER.decode(b));
});

// 5b. parseFloat on already-decoded string (control: how much is decode vs parse).
let nsi = 0;
const r7 = bench('Number(string) (no decode)', 5_000_000, () => {
  Number(numStrs[nsi++ & 7]!);
});

// 6. decodeNumber — hand-rolled byte→number parser used by v13. Inline copy
//    of the v13 algorithm so the microbench measures the decode path itself
//    (no class lookup / `this` binding cost) — establishes the falsification
//    floor (<80 ns/op) for plan 13.
const POW10_MB: readonly number[] = [
  1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21,
  1e22,
];
const SHARED_DECODER_MB = SHARED_DECODER;
function decodeNumber(buf: Uint8Array, len: number): number {
  let i = 0;
  let neg = false;
  if (buf[0] === 0x2d) {
    neg = true;
    i = 1;
  }
  let digits = 0;
  let intDigits = 0;
  while (i < len) {
    const b = buf[i]!;
    if (b < 0x30 || b > 0x39) break;
    digits = digits * 10 + (b - 0x30);
    intDigits++;
    i++;
  }
  if (i === len) {
    if (intDigits > 15) return Number(SHARED_DECODER_MB.decode(buf.subarray(0, len)));
    if (digits === 0 && neg) return -0;
    return neg ? -digits : digits;
  }
  let fracDigits = 0;
  if (buf[i] === 0x2e) {
    i++;
    while (i < len) {
      const b = buf[i]!;
      if (b < 0x30 || b > 0x39) break;
      digits = digits * 10 + (b - 0x30);
      fracDigits++;
      i++;
    }
  }
  let expSign = 1;
  let expVal = 0;
  if (i < len && (buf[i] === 0x65 || buf[i] === 0x45)) {
    i++;
    if (buf[i] === 0x2b) i++;
    else if (buf[i] === 0x2d) {
      expSign = -1;
      i++;
    }
    while (i < len) expVal = expVal * 10 + (buf[i++]! - 0x30);
  }
  const sigDigits = intDigits + fracDigits;
  const finalExp = expSign * expVal - fracDigits;
  if (sigDigits > 15 || finalExp > 22 || finalExp < -22) {
    return Number(SHARED_DECODER_MB.decode(buf.subarray(0, len)));
  }
  let value: number;
  if (finalExp === 0) value = digits;
  else if (finalExp > 0) value = digits * POW10_MB[finalExp]!;
  else value = digits / POW10_MB[-finalExp]!;
  if (neg) {
    if (value === 0) return -0;
    return -value;
  }
  return value;
}
// 7. asciiToString + Number — the v17 (plan 17) number path. JSON number
//    tokens are ASCII by grammar and short, so the string can be built with
//    String.fromCharCode instead of paying TextDecoder's fixed per-call cost.
//    An explicit arg list per length keeps the call monomorphic; the switch is
//    abbreviated here to the lengths the sample data uses.
function asciiToStringMB(b: Uint8Array, len: number): string {
  switch (len) {
    case 1:
      return String.fromCharCode(b[0]!);
    case 2:
      return String.fromCharCode(b[0]!, b[1]!);
    case 3:
      return String.fromCharCode(b[0]!, b[1]!, b[2]!);
    case 4:
      return String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!);
    case 5:
      return String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!, b[4]!);
    case 6:
      return String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!, b[4]!, b[5]!);
    case 7:
      return String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!, b[4]!, b[5]!, b[6]!);
    case 8:
      return String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!, b[4]!, b[5]!, b[6]!, b[7]!);
    default:
      return SHARED_DECODER.decode(b.subarray(0, len));
  }
}
let ai = 0;
const r9 = bench('Number(asciiToString) (v17)', 5_000_000, () => {
  const idx = ai++ & 7;
  Number(asciiToStringMB(numBufs[idx]!, numBufs[idx]!.length));
});

const numByteBufs = numStrs.map((s) => new TextEncoder().encode(s));
const numByteLens = numByteBufs.map((b) => b.length);
let dni = 0;
const r8 = bench('decodeNumber (hand-rolled, v13)', 5_000_000, () => {
  const idx = dni++ & 7;
  decodeNumber(numByteBufs[idx]!, numByteLens[idx]!);
});

const all = [r1, r2, r3, r4, r5, r6, r7, r8, r9];
const headerName = 'component';
const nameWidth = Math.max(headerName.length, ...all.map((r) => r.name.length));
console.log('component'.padEnd(nameWidth) + '  ns/op       ops/sec');
console.log('-'.repeat(nameWidth) + '  ' + '-'.repeat(10) + '  ' + '-'.repeat(14));
for (const r of all) {
  console.log(
    r.name.padEnd(nameWidth) +
      '  ' +
      r.nsPerOp.toFixed(1).padStart(10) +
      '  ' +
      r.opsPerSec.toExponential(3).padStart(14),
  );
}
