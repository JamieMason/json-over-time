import type { JsonValue } from 'type-fest';

export type JsonListenerV6 = (value: JsonValue, path: string) => void;

// ─── Byte constants ──────────────────────────────────────────────────────────
// Hoisted to module scope so they aren't re-bound on every parser instantiation.

const B_TAB = 0x09;
const B_NEWLINE = 0x0a;
const B_RETURN = 0x0d;
const B_SPACE = 0x20;
const B_DOUBLE_QUOTE = 0x22;
const B_PLUS = 0x2b;
const B_COMMA = 0x2c;
const B_MINUS = 0x2d;
const B_FULL_STOP = 0x2e;
const B_FORWARD_SLASH = 0x2f;
const B_ZERO = 0x30;
const B_NINE = 0x39;
const B_COLON = 0x3a;
const B_UPPER_A = 0x41;
const B_UPPER_E = 0x45;
const B_UPPER_F = 0x46;
const B_OPENING_SQ = 0x5b;
const B_BACK_SLASH = 0x5c;
const B_CLOSING_SQ = 0x5d;
const B_LOWER_B = 0x62;
const B_LOWER_E = 0x65;
const B_LOWER_F = 0x66;
const B_LOWER_N = 0x6e;
const B_LOWER_R = 0x72;
const B_LOWER_T = 0x74;
const B_LOWER_U = 0x75;
const B_OPENING_CURLY = 0x7b;
const B_CLOSING_CURLY = 0x7d;

// Hex digit parsing offsets
const B_AT_SIGN = 0x40; // upper bound for '0'-'9' range (0x30..0x3F)
const B_HEX_LOWER_A = 0x61; // lower bound of a-f hex range
const B_HEX_LOWER_OFFSET = 0x57; // byte - 0x57 → 10..15 for 'a'-'f'
const B_HEX_UPPER_OFFSET = 0x37; // byte - 0x37 → 10..15 for 'A'-'F'

// Primitive keyword remaining bytes (the characters after the first one)
const RUE_BYTES = new Uint8Array([0x72, 0x75, 0x65]); // "rue"
const ALSE_BYTES = new Uint8Array([0x61, 0x6c, 0x73, 0x65]); // "alse"
const ULL_BYTES = new Uint8Array([0x75, 0x6c, 0x6c]); // "ull"

// ─── Pre-computed integer-to-string cache ────────────────────────────────────
// Array index paths call String(idx) on every element. Pre-computed table
// eliminates conversion for common case (indices 0–4095).
const IDX_STR: string[] = Array.from({ length: 4096 }, (_, i) => String(i));

// Shared across all parser instances (decode() without {stream:true} is stateless).
const SHARED_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// Powers of ten exactly representable in double IEEE-754 (10^0..10^22).
// Multiplying or dividing by these is bit-exact; outside this range
// decodeNumber falls back to Number(string) for correctness.
const POW10: readonly number[] = [
  1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21,
  1e22,
];

// Longest token asciiToString builds with an explicit fromCharCode arg list.
// Covers every double literal JSON.stringify can emit (worst case
// "-1.2345678901234567e-308" = 24 chars); longer tokens fall back to decode().
const ASCII_MAX = 24;

// ─── Object-key intern cache ─────────────────────────────────────────────────
// Object keys repeat heavily (real JSON reuses a tiny fixed key set), but the
// baseline re-runs TextDecoder.decode + allocates a fresh string on every
// occurrence. Cache decoded keys by their raw UTF-8 bytes: hash the byte range,
// then byte-compare candidates (collision-safe) and reuse the interned string on
// a hit — skipping both the decode() call and the allocation. Bounded so an
// adversarial all-distinct-keys document degrades to baseline behaviour, never
// worse. Cache is per-instance (module-scope mutable state is forbidden); the
// redundancy is within a single document, so this still captures ~all of it.
const KEY_CACHE_CAP = 1024;

// ─── String-value intern table (plan 18) ─────────────────────────────────────
// Values repeat too, but unlike keys their distinct count is unbounded
// (string-heavy: 167,227 distinct), so the key cache's grow-until-capped Map
// would thrash. This is a direct-mapped table instead: one slot per bucket,
// newest wins, collisions overwrite. O(1), no eviction bookkeeping, bounded
// memory, and a hot working set survives naturally.
//
// VALUE_TABLE_SIZE must be a power of two (index = hash & MASK). Simulated hit
// rates over the fixtures in document order (share of ALL value decodes
// avoided): 1024 → 36.6%, 4096 → 41.6%, 16384 → 47.0%, 65536 → 51.6% on
// string-heavy; 100% at every size on non-ascii. 4096 is the knee — 16384
// buys 5.4 points for 4× the per-instance memory.
const VALUE_TABLE_SIZE = 4096;
const VALUE_TABLE_MASK = VALUE_TABLE_SIZE - 1;

// v18 stored each slot's candidate bytes as a fresh `buf.slice(0, len)`. That
// allocated on every *miss* — ~187,000 per string-heavy parse, pushing
// allocation up 18% and turning a predicted win into a 10.6% regression. Here
// every slot instead owns a fixed region of one arena (slot i owns
// arena[i * VALUE_MAX_LEN ...]), so a miss copies bytes into space that already
// exists and allocates nothing. Costs one 256 KB Uint8Array per instance,
// allocated lazily on the first eligible value.
const VALUE_ARENA_BYTES = VALUE_TABLE_SIZE * 64;

// The other half of the v18 fix: interning only pays off at a high hit rate.
// Sample the first VALUE_SAMPLE eligible values; if fewer than 60% hit, switch
// the table off for the rest of the document and never turn it back on. A
// low-redundancy document then costs one bounded sampling window and otherwise
// behaves exactly like v17. non-ascii (7 distinct values, ~100% hits) never
// trips it; string-heavy (41.6% measured) trips it almost immediately.
const VALUE_SAMPLE = 4096;
const VALUE_MIN_HIT_RATE = 0.6;

// Gate in **bytes**, not characters. This distinction decides the whole
// attempt: non-ascii's values average 49.3 UTF-8 bytes (27.3 characters), so a
// 32-byte gate would make 0% of that fixture eligible and forfeit the largest
// bar in the matrix. At 64 bytes, 100% of non-ascii and 86.6% of string-heavy
// value decodes are eligible. Above the gate, values are usually unique and
// hashing them costs more than it saves.
const VALUE_MAX_LEN = 64;

interface KeyEntry {
  bytes: Uint8Array;
  str: string;
  next: KeyEntry | null;
}

function keyBytesEqual(a: Uint8Array, buf: Uint8Array, len: number): boolean {
  if (a.length !== len) return false;
  for (let i = 0; i < len; i++) if (a[i] !== buf[i]) return false;
  return true;
}

// ─── Parse states ────────────────────────────────────────────────────────────
// Each state is an integer constant rather than a closure, allowing V8 to
// compile the central dispatch switch as an efficient jump table.

const enum State {
  VALUE = 0, // expecting any value to start
  STRING = 1, // inside string value or key body
  STR_ESC = 2, // after \ in string
  STR_HEX = 3, // parsing \uXXXX in string
  STR_UTF8 = 4, // multi-byte UTF-8 continuation bytes in string
  NUM_NEG = 5, // saw minus, expecting first digit
  NUM_ZERO = 6, // saw leading zero
  NUM_INT = 7, // non-zero integer digits
  NUM_DOT = 8, // after decimal point, must see digit
  NUM_FRAC = 9, // fractional digits
  NUM_ESIGN = 10, // after e/E, expecting sign or digit
  NUM_EXP = 11, // exponent digits
  PRIM = 12, // parsing true / false / null keyword
  OBJ_OPEN = 13, // after {: first entry — accepts } or "
  OBJ_KEY_START = 14, // after comma in object: must see " (} is illegal)
  OBJ_COLON = 15, // expecting :
  OBJ_COMMA = 16, // after object value: , or }
  ARR_OPEN = 17, // after [: first element — accepts ] or any value
  ARR_COMMA = 18, // after array element: , or ]
}

// ─── Stack frame & free-list ─────────────────────────────────────────────────
// Plain-object frames are returned to a free-list instead of being GC'd,
// eliminating heap allocation pressure for deeply or repeatedly nested JSON.

interface Frame {
  isArray: boolean;
  value: Record<string, unknown> | unknown[];
  path: string;
  key: string;
}

function childPath(parentPath: string, key: string): string {
  return parentPath ? `${parentPath}.${key}` : key;
}

// ─── Parser class ─────────────────────────────────────────────────────────────
// Methods live on the prototype (shared, no per-instance closure allocation).
// All mutable state is declared in the constructor body in a fixed order so V8
// produces one stable hidden class for every instance.

// v16 (plan 16): adds a byte-keyed object-key intern cache (see internKey) to
// skip redundant TextDecoder.decode + allocation on repeated keys. Base = v10.
//
// v19 (plan 18, revision): v18's string-value intern table with the two costs
// that sank it removed — a fixed-region byte arena so a miss allocates nothing,
// and an adaptive switch-off when the sampled hit rate is too low to pay for
// itself. Repeated values still share one string object (see internValue).
// Base = v17; v18 is the parked first attempt.
//
// v17 (plan 17): removes TextDecoder from the number path entirely. Number
// tokens are ASCII by grammar and at most a couple of dozen bytes, so
// asciiToString builds the string with String.fromCharCode instead of paying
// decode()'s ~260 ns fixed per-call cost, and decodeNumber skips the string
// altogether for significands that fit exactly in a double. Base = v16.
export class JsonOverTimeV19 {
  // Listener and its declared arity, captured once at construction.
  // If the listener declares < 2 params it doesn't read `path`, so we skip
  // path construction entirely and call through a one-arg site so V8 doesn't
  // see an arity mismatch on the call.
  private emit: JsonListenerV6;
  private needsPath: boolean;

  // ── Per-instance parse state ─────────────────────────────────────────────
  private st: State;

  // True while reading the bytes of an object key (rather than a string value).
  // Lets the four STRING/STR_* states cover both keys and values, avoiding a
  // parallel set of OBJ_KEY_* states.
  private parsingKey: boolean;

  // Container nesting stack (objects and arrays)
  private stack: Frame[];
  private stackTop: number;

  // Path string for the value currently being parsed
  private currentPath: string;

  // ── String / key buffer ──────────────────────────────────────────────────
  // Characters are written as raw UTF-8 bytes into a fixed buffer; the string
  // is materialised exactly once via TextDecoder.decode() at the closing quote,
  // avoiding O(n²) per-byte string concatenation.
  private strBuf: Uint8Array; // 64 KiB covers all typical JSON strings
  private strLen: number;

  // ── Hex escape ────────────────────────────────────────────────────────────
  private hexLeft: number;
  private hexNum: number;

  // ── UTF-8 multi-byte continuation tracking ────────────────────────────────
  private utf8Left: number;

  // ── Number accumulation buffer ────────────────────────────────────────────
  private numBuf: Uint8Array; // numbers are at most ~20 chars
  private numLen: number;

  // ── Primitive keyword matching ────────────────────────────────────────────
  private primExpected: Uint8Array;
  private primLen: number;
  private primIdx: number;
  private primVal: boolean | null;

  // ── Frame pool ────────────────────────────────────────────────────────────
  private pool: Frame[];
  private poolTop: number;

  // ── Object-key intern cache (byte-keyed; see internKey) ──────────────────────
  private keyCache: Map<number, KeyEntry>;
  private keyCacheSize: number;

  // ── String-value intern table (direct-mapped; see internValue) ─────────────
  // Allocated lazily on the first eligible value so documents without short
  // repeated strings (number-heavy, deeply-nested) never pay for the arrays.
  private valArena: Uint8Array | null;
  private valLen: Int32Array | null;
  private valStr: string[] | null;
  private valEnabled: boolean;
  private valHits: number;
  private valSeen: number;

  constructor(emit: JsonListenerV6) {
    this.emit = emit;
    this.needsPath = emit.length >= 2;
    this.st = State.VALUE;
    this.parsingKey = false;
    this.stack = [];
    this.stackTop = -1;
    this.currentPath = '';
    this.strBuf = new Uint8Array(65536);
    this.strLen = 0;
    this.hexLeft = 0;
    this.hexNum = 0;
    this.utf8Left = 0;
    this.numBuf = new Uint8Array(64);
    this.numLen = 0;
    this.primExpected = RUE_BYTES;
    this.primLen = 0;
    this.primIdx = 0;
    this.primVal = null;
    this.pool = new Array<Frame>(64);
    this.poolTop = -1;
    this.keyCache = new Map();
    this.keyCacheSize = 0;
    this.valArena = null;
    this.valLen = null;
    this.valStr = null;
    this.valEnabled = true;
    this.valHits = 0;
    this.valSeen = 0;
  }

  // ── Frame pool ─────────────────────────────────────────────────────────────

  private acquireFrame(isArray: boolean, value: Record<string, unknown> | unknown[], path: string): Frame {
    let f: Frame;
    if (this.poolTop >= 0) {
      f = this.pool[this.poolTop--]!;
    } else {
      f = {
        isArray: false,
        value: Object.create(null) as Record<string, unknown>,
        path: '',
        key: '',
      };
    }
    f.isArray = isArray;
    f.value = value;
    f.path = path;
    f.key = '';
    return f;
  }

  private releaseFrame(f: Frame): void {
    this.pool[++this.poolTop] = f;
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private parseHexDigit(b: number): number {
    if (b >= B_ZERO && b < B_AT_SIGN) return b - B_ZERO;
    if (b >= B_HEX_LOWER_A && b <= B_LOWER_F) return b - B_HEX_LOWER_OFFSET;
    if (b >= B_UPPER_A && b <= B_UPPER_F) return b - B_HEX_UPPER_OFFSET;
    throw new Error(`Expected hex char in string hex escape: 0x${b.toString(16)}`);
  }

  /** Encode a Unicode code point as UTF-8 bytes into strBuf. */
  private writeCodePoint(cp: number): void {
    const buf = this.strBuf;
    if (cp < 0x80) {
      buf[this.strLen++] = cp;
    } else if (cp < 0x800) {
      buf[this.strLen++] = 0xc0 | (cp >> 6);
      buf[this.strLen++] = 0x80 | (cp & 0x3f);
    } else if (cp < 0x10000) {
      buf[this.strLen++] = 0xe0 | (cp >> 12);
      buf[this.strLen++] = 0x80 | ((cp >> 6) & 0x3f);
      buf[this.strLen++] = 0x80 | (cp & 0x3f);
    } else {
      buf[this.strLen++] = 0xf0 | (cp >> 18);
      buf[this.strLen++] = 0x80 | ((cp >> 12) & 0x3f);
      buf[this.strLen++] = 0x80 | ((cp >> 6) & 0x3f);
      buf[this.strLen++] = 0x80 | (cp & 0x3f);
    }
  }

  // ── Value completion ───────────────────────────────────────────────────────

  private completeValue(value: unknown, path: string): void {
    if (this.needsPath) {
      this.emit(value as JsonValue, path);
    } else {
      (this.emit as (v: JsonValue) => void)(value as JsonValue);
    }
    if (this.stackTop < 0) {
      // Root-level value complete — reset state so the instance can be reused.
      this.st = State.VALUE;
      this.currentPath = '';
      return;
    }
    const frame = this.stack[this.stackTop]!;
    if (frame.isArray) {
      (frame.value as unknown[]).push(value);
      this.st = State.ARR_COMMA;
    } else {
      (frame.value as Record<string, unknown>)[frame.key] = value;
      this.st = State.OBJ_COMMA;
    }
  }

  private closeContainer(): void {
    const frame = this.stack[this.stackTop--]!;
    const value = frame.value;
    const path = frame.path;
    this.releaseFrame(frame);
    this.completeValue(value, path);
  }

  // Numbers are terminated by the first non-numeric byte; that byte must be
  // re-dispatched after the number is emitted.
  // Build a string from numBuf[0..len] without TextDecoder. JSON number tokens
  // are ASCII by grammar, so every byte maps 1:1 to a code unit and no UTF-8
  // decoding is needed. An explicit argument list per length keeps the
  // fromCharCode call monomorphic and avoids apply()'s spread cost — measured
  // at ~215 ns/token against ~412 ns for the decode() round-trip on the
  // 17-significant-digit tokens that dominate the number-heavy fixture.
  private asciiToString(len: number): string {
    const b = this.numBuf;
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
      case 9:
        return String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!, b[4]!, b[5]!, b[6]!, b[7]!, b[8]!);
      case 10:
        return String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!, b[4]!, b[5]!, b[6]!, b[7]!, b[8]!, b[9]!);
      case 11:
        return String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!, b[4]!, b[5]!, b[6]!, b[7]!, b[8]!, b[9]!, b[10]!);
      case 12:
        return String.fromCharCode(
          b[0]!,
          b[1]!,
          b[2]!,
          b[3]!,
          b[4]!,
          b[5]!,
          b[6]!,
          b[7]!,
          b[8]!,
          b[9]!,
          b[10]!,
          b[11]!,
        );
      case 13:
        return String.fromCharCode(
          b[0]!,
          b[1]!,
          b[2]!,
          b[3]!,
          b[4]!,
          b[5]!,
          b[6]!,
          b[7]!,
          b[8]!,
          b[9]!,
          b[10]!,
          b[11]!,
          b[12]!,
        );
      case 14:
        return String.fromCharCode(
          b[0]!,
          b[1]!,
          b[2]!,
          b[3]!,
          b[4]!,
          b[5]!,
          b[6]!,
          b[7]!,
          b[8]!,
          b[9]!,
          b[10]!,
          b[11]!,
          b[12]!,
          b[13]!,
        );
      case 15:
        return String.fromCharCode(
          b[0]!,
          b[1]!,
          b[2]!,
          b[3]!,
          b[4]!,
          b[5]!,
          b[6]!,
          b[7]!,
          b[8]!,
          b[9]!,
          b[10]!,
          b[11]!,
          b[12]!,
          b[13]!,
          b[14]!,
        );
      case 16:
        return String.fromCharCode(
          b[0]!,
          b[1]!,
          b[2]!,
          b[3]!,
          b[4]!,
          b[5]!,
          b[6]!,
          b[7]!,
          b[8]!,
          b[9]!,
          b[10]!,
          b[11]!,
          b[12]!,
          b[13]!,
          b[14]!,
          b[15]!,
        );
      case 17:
        return String.fromCharCode(
          b[0]!,
          b[1]!,
          b[2]!,
          b[3]!,
          b[4]!,
          b[5]!,
          b[6]!,
          b[7]!,
          b[8]!,
          b[9]!,
          b[10]!,
          b[11]!,
          b[12]!,
          b[13]!,
          b[14]!,
          b[15]!,
          b[16]!,
        );
      case 18:
        return String.fromCharCode(
          b[0]!,
          b[1]!,
          b[2]!,
          b[3]!,
          b[4]!,
          b[5]!,
          b[6]!,
          b[7]!,
          b[8]!,
          b[9]!,
          b[10]!,
          b[11]!,
          b[12]!,
          b[13]!,
          b[14]!,
          b[15]!,
          b[16]!,
          b[17]!,
        );
      case 19:
        return String.fromCharCode(
          b[0]!,
          b[1]!,
          b[2]!,
          b[3]!,
          b[4]!,
          b[5]!,
          b[6]!,
          b[7]!,
          b[8]!,
          b[9]!,
          b[10]!,
          b[11]!,
          b[12]!,
          b[13]!,
          b[14]!,
          b[15]!,
          b[16]!,
          b[17]!,
          b[18]!,
        );
      case 20:
        return String.fromCharCode(
          b[0]!,
          b[1]!,
          b[2]!,
          b[3]!,
          b[4]!,
          b[5]!,
          b[6]!,
          b[7]!,
          b[8]!,
          b[9]!,
          b[10]!,
          b[11]!,
          b[12]!,
          b[13]!,
          b[14]!,
          b[15]!,
          b[16]!,
          b[17]!,
          b[18]!,
          b[19]!,
        );
      case 21:
        return String.fromCharCode(
          b[0]!,
          b[1]!,
          b[2]!,
          b[3]!,
          b[4]!,
          b[5]!,
          b[6]!,
          b[7]!,
          b[8]!,
          b[9]!,
          b[10]!,
          b[11]!,
          b[12]!,
          b[13]!,
          b[14]!,
          b[15]!,
          b[16]!,
          b[17]!,
          b[18]!,
          b[19]!,
          b[20]!,
        );
      case 22:
        return String.fromCharCode(
          b[0]!,
          b[1]!,
          b[2]!,
          b[3]!,
          b[4]!,
          b[5]!,
          b[6]!,
          b[7]!,
          b[8]!,
          b[9]!,
          b[10]!,
          b[11]!,
          b[12]!,
          b[13]!,
          b[14]!,
          b[15]!,
          b[16]!,
          b[17]!,
          b[18]!,
          b[19]!,
          b[20]!,
          b[21]!,
        );
      case 23:
        return String.fromCharCode(
          b[0]!,
          b[1]!,
          b[2]!,
          b[3]!,
          b[4]!,
          b[5]!,
          b[6]!,
          b[7]!,
          b[8]!,
          b[9]!,
          b[10]!,
          b[11]!,
          b[12]!,
          b[13]!,
          b[14]!,
          b[15]!,
          b[16]!,
          b[17]!,
          b[18]!,
          b[19]!,
          b[20]!,
          b[21]!,
          b[22]!,
        );
      case ASCII_MAX:
        return String.fromCharCode(
          b[0]!,
          b[1]!,
          b[2]!,
          b[3]!,
          b[4]!,
          b[5]!,
          b[6]!,
          b[7]!,
          b[8]!,
          b[9]!,
          b[10]!,
          b[11]!,
          b[12]!,
          b[13]!,
          b[14]!,
          b[15]!,
          b[16]!,
          b[17]!,
          b[18]!,
          b[19]!,
          b[20]!,
          b[21]!,
          b[22]!,
          b[23]!,
        );
      default:
        return SHARED_DECODER.decode(b.subarray(0, len));
    }
  }

  // Parse numBuf[0..len] to a double without materialising a string, for the
  // significands where that is provably bit-exact: the combined significand
  // must fit in 2^53 (≤ 15 decimal digits) and the final power of ten must be
  // exactly representable (|k| ≤ 22) — the Clinger fast-path conditions.
  // Anything else defers to Number(asciiToString(len)), which is exact by
  // construction. Lifted from v13, whose only flaw was that this deferral
  // still paid for a decode(); it no longer does.
  private decodeNumber(len: number): number {
    const buf = this.numBuf;
    let i = 0;
    let neg = false;
    if (buf[0] === B_MINUS) {
      neg = true;
      i = 1;
    }

    // Integer-part digits accumulate into `digits`; intDigits counts them so
    // we know the size of the significand and can detect 16+ digit overflow.
    let digits = 0;
    let intDigits = 0;
    while (i < len) {
      const b = buf[i]!;
      if (b < B_ZERO || b > B_NINE) break;
      digits = digits * 10 + (b - B_ZERO);
      intDigits++;
      i++;
    }

    // Pure integer (no '.', no 'e') — the most common case in real JSON, and
    // 100% of the deeply-nested fixture.
    if (i === len) {
      if (intDigits > 15) return Number(this.asciiToString(len));
      // Preserve -0 (JSON allows it, Object.is(-0, 0) is false).
      if (digits === 0 && neg) return -0;
      return neg ? -digits : digits;
    }

    // Fractional digits accumulate into the same `digits` accumulator so that
    // `digits` ultimately holds intPart * 10^fracDigits + fracPart.
    let fracDigits = 0;
    if (buf[i] === B_FULL_STOP) {
      i++;
      while (i < len) {
        const b = buf[i]!;
        if (b < B_ZERO || b > B_NINE) break;
        digits = digits * 10 + (b - B_ZERO);
        fracDigits++;
        i++;
      }
    }

    // Exponent (e/E [+/-]? digits).
    let expSign = 1;
    let expVal = 0;
    if (i < len && (buf[i] === B_LOWER_E || buf[i] === B_UPPER_E)) {
      i++;
      if (buf[i] === B_PLUS) {
        i++;
      } else if (buf[i] === B_MINUS) {
        expSign = -1;
        i++;
      }
      while (i < len) {
        expVal = expVal * 10 + (buf[i++]! - B_ZERO);
      }
    }

    const sigDigits = intDigits + fracDigits;
    const finalExp = expSign * expVal - fracDigits;
    if (sigDigits > 15 || finalExp > 22 || finalExp < -22) {
      return Number(this.asciiToString(len));
    }

    let value: number;
    if (finalExp === 0) {
      value = digits;
    } else if (finalExp > 0) {
      value = digits * POW10[finalExp]!;
    } else {
      value = digits / POW10[-finalExp]!;
    }
    if (neg) {
      if (value === 0) return -0;
      return -value;
    }
    return value;
  }

  private completeNumber(terminatingByte: number | undefined): void {
    const len = this.numLen;
    // A token this long cannot have ≤ 15 significant digits unless it is
    // mostly padding, so skip decodeNumber's scan and build the string once.
    // Both branches are exact; this only decides which is cheaper.
    const num = len < 17 ? this.decodeNumber(len) : Number(this.asciiToString(len));
    this.numLen = 0;
    this.completeValue(num, this.currentPath);
    if (terminatingByte !== undefined) {
      this.processByte(terminatingByte);
    }
  }

  // ── Per-state byte handlers ────────────────────────────────────────────────

  private processValue(byte: number): void {
    if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) return;
    if (byte === B_DOUBLE_QUOTE) {
      this.strLen = 0;
      this.parsingKey = false;
      this.st = State.STRING;
      return;
    }
    if (byte === B_OPENING_CURLY) {
      this.stack[++this.stackTop] = this.acquireFrame(
        false,
        Object.create(null) as Record<string, unknown>,
        this.currentPath,
      );
      this.st = State.OBJ_OPEN;
      return;
    }
    if (byte === B_OPENING_SQ) {
      this.stack[++this.stackTop] = this.acquireFrame(true, [], this.currentPath);
      this.st = State.ARR_OPEN;
      return;
    }
    if (byte === B_MINUS) {
      this.numBuf[0] = B_MINUS;
      this.numLen = 1;
      this.st = State.NUM_NEG;
      return;
    }
    if (byte === B_ZERO) {
      this.numBuf[0] = B_ZERO;
      this.numLen = 1;
      this.st = State.NUM_ZERO;
      return;
    }
    if (byte > B_ZERO && byte <= B_NINE) {
      this.numBuf[0] = byte;
      this.numLen = 1;
      this.st = State.NUM_INT;
      return;
    }
    if (byte === B_LOWER_T) {
      this.primExpected = RUE_BYTES;
      this.primLen = 3;
      this.primIdx = 0;
      this.primVal = true;
      this.st = State.PRIM;
      return;
    }
    if (byte === B_LOWER_F) {
      this.primExpected = ALSE_BYTES;
      this.primLen = 4;
      this.primIdx = 0;
      this.primVal = false;
      this.st = State.PRIM;
      return;
    }
    if (byte === B_LOWER_N) {
      this.primExpected = ULL_BYTES;
      this.primLen = 3;
      this.primIdx = 0;
      this.primVal = null;
      this.st = State.PRIM;
      return;
    }
    throw new Error(`Unexpected byte: 0x${byte.toString(16)}`);
  }

  private processString(byte: number): void {
    if (byte === B_DOUBLE_QUOTE) {
      const len = this.strLen;
      this.strLen = 0;
      if (this.parsingKey) {
        this.stack[this.stackTop]!.key = this.internKey(len);
        this.st = State.OBJ_COLON;
      } else {
        const v =
          this.valEnabled && len <= VALUE_MAX_LEN
            ? this.internValue(len)
            : SHARED_DECODER.decode(this.strBuf.subarray(0, len));
        this.completeValue(v, this.currentPath);
      }
      return;
    }
    if (byte === B_BACK_SLASH) {
      this.st = State.STR_ESC;
      return;
    }
    if (byte & 0x80) {
      this.strBuf[this.strLen++] = byte;
      if (byte >= 0xf0) {
        this.utf8Left = 3;
      } else if (byte >= 0xe0) {
        this.utf8Left = 2;
      } else if (byte >= 0xc0) {
        this.utf8Left = 1;
      } else {
        throw new Error(`Invalid byte in UTF8: 0x${byte.toString(16)}`);
      }
      this.st = State.STR_UTF8;
      return;
    }
    if (byte < B_SPACE) throw new Error(`Unexpected control character: 0x${byte.toString(16)}`);
    this.strBuf[this.strLen++] = byte;
  }

  // Return the interned string for the current key bytes strBuf[0..len],
  // decoding (and caching) only on the first occurrence. Byte-compares on a hash
  // hit so a hash collision can never return the wrong key.
  // Same idea as internKey, different table. Values are user data rather than
  // property names, so a hit means the *same string object* is emitted for
  // every repeat — unobservable via mutation (JS strings are immutable) but
  // observable via ===. That is the one behaviour change in this attempt.
  //
  // The byte-compare on hit is mandatory: a direct-mapped slot can hold a
  // different value that merely hashes to the same bucket, so a miss and a
  // collision are indistinguishable until the bytes are checked. Either way we
  // decode and overwrite the slot.
  private internValue(len: number): string {
    const buf = this.strBuf;
    let h = 0x811c9dc5;
    for (let i = 0; i < len; i++) {
      h ^= buf[i]!;
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    const idx = h & VALUE_TABLE_MASK;

    let arena = this.valArena;
    if (arena === null) {
      arena = this.valArena = new Uint8Array(VALUE_ARENA_BYTES);
      this.valLen = new Int32Array(VALUE_TABLE_SIZE);
      this.valStr = new Array<string>(VALUE_TABLE_SIZE).fill('');
    }
    const lens = this.valLen!;
    const base = idx << 6; // idx * 64, the slot's fixed region

    if (lens[idx] === len) {
      let same = true;
      for (let i = 0; i < len; i++) {
        if (arena[base + i] !== buf[i]) {
          same = false;
          break;
        }
      }
      if (same) {
        // Read the slot *before* the hit-rate check, which may null the tables.
        const hit = this.valStr![idx]!;
        this.valHits++;
        if (++this.valSeen === VALUE_SAMPLE) this.checkValueHitRate();
        return hit;
      }
    }

    // Miss, or a collision holding a different value. Either way: decode, then
    // overwrite the slot in place — no allocation beyond the string itself.
    const s = SHARED_DECODER.decode(buf.subarray(0, len));
    for (let i = 0; i < len; i++) arena[base + i] = buf[i]!;
    lens[idx] = len;
    this.valStr![idx] = s;
    if (++this.valSeen === VALUE_SAMPLE) this.checkValueHitRate();
    return s;
  }

  // Called once, at the end of the sampling window.
  private checkValueHitRate(): void {
    if (this.valHits / VALUE_SAMPLE >= VALUE_MIN_HIT_RATE) return;
    this.valEnabled = false;
    this.valArena = null;
    this.valLen = null;
    this.valStr = null;
  }

  private internKey(len: number): string {
    const buf = this.strBuf;
    // FNV-1a over buf[0..len], masked to a 30-bit SMI so Map keys never box.
    let h = 0x811c9dc5;
    for (let i = 0; i < len; i++) {
      h ^= buf[i]!;
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    h &= 0x3fffffff;
    const head = this.keyCache.get(h);
    let n: KeyEntry | null | undefined = head;
    while (n) {
      if (keyBytesEqual(n.bytes, buf, len)) return n.str;
      n = n.next;
    }
    // Miss (or hash collision with a different key): decode, then cache if room.
    const s = SHARED_DECODER.decode(buf.subarray(0, len));
    if (this.keyCacheSize < KEY_CACHE_CAP) {
      this.keyCache.set(h, { bytes: buf.slice(0, len), str: s, next: head ?? null });
      this.keyCacheSize++;
    }
    return s;
  }

  private processStrEsc(byte: number): void {
    switch (byte) {
      case B_DOUBLE_QUOTE:
      case B_BACK_SLASH:
      case B_FORWARD_SLASH:
        this.strBuf[this.strLen++] = byte;
        this.st = State.STRING;
        return;
      case B_LOWER_B:
        this.strBuf[this.strLen++] = 0x08;
        this.st = State.STRING;
        return;
      case B_LOWER_F:
        this.strBuf[this.strLen++] = 0x0c;
        this.st = State.STRING;
        return;
      case B_LOWER_N:
        this.strBuf[this.strLen++] = 0x0a;
        this.st = State.STRING;
        return;
      case B_LOWER_R:
        this.strBuf[this.strLen++] = 0x0d;
        this.st = State.STRING;
        return;
      case B_LOWER_T:
        this.strBuf[this.strLen++] = 0x09;
        this.st = State.STRING;
        return;
      case B_LOWER_U:
        this.hexLeft = 4;
        this.hexNum = 0;
        this.st = State.STR_HEX;
        return;
      default:
        throw new Error('Unexpected escaped string');
    }
  }

  private processStrHex(byte: number): void {
    this.hexNum |= this.parseHexDigit(byte) << (--this.hexLeft * 4);
    if (this.hexLeft === 0) {
      this.writeCodePoint(this.hexNum);
      this.hexNum = 0;
      this.st = State.STRING;
    }
  }

  private processStrUtf8(byte: number): void {
    if ((byte & 0xc0) !== 0x80) throw new Error(`Invalid byte in UTF8: 0x${byte.toString(16)}`);
    this.strBuf[this.strLen++] = byte;
    if (--this.utf8Left === 0) this.st = State.STRING;
  }

  private processNumber(byte: number): void {
    switch (this.st) {
      case State.NUM_NEG:
        if (byte === B_ZERO) {
          this.numBuf[this.numLen++] = B_ZERO;
          this.st = State.NUM_ZERO;
          return;
        }
        if (byte > B_ZERO && byte <= B_NINE) {
          this.numBuf[this.numLen++] = byte;
          this.st = State.NUM_INT;
          return;
        }
        throw new Error(`Invalid number: 0x${byte.toString(16)}`);

      case State.NUM_ZERO:
        if (byte === B_FULL_STOP) {
          this.numBuf[this.numLen++] = B_FULL_STOP;
          this.st = State.NUM_DOT;
          return;
        }
        if (byte === B_LOWER_E || byte === B_UPPER_E) {
          this.numBuf[this.numLen++] = byte;
          this.st = State.NUM_ESIGN;
          return;
        }
        this.completeNumber(byte);
        return;

      case State.NUM_INT:
        if (byte >= B_ZERO && byte <= B_NINE) {
          this.numBuf[this.numLen++] = byte;
          return;
        }
        if (byte === B_FULL_STOP) {
          this.numBuf[this.numLen++] = B_FULL_STOP;
          this.st = State.NUM_DOT;
          return;
        }
        if (byte === B_LOWER_E || byte === B_UPPER_E) {
          this.numBuf[this.numLen++] = byte;
          this.st = State.NUM_ESIGN;
          return;
        }
        this.completeNumber(byte);
        return;

      case State.NUM_DOT:
        if (byte >= B_ZERO && byte <= B_NINE) {
          this.numBuf[this.numLen++] = byte;
          this.st = State.NUM_FRAC;
          return;
        }
        throw new Error(`Invalid number (expected digit after .): 0x${byte.toString(16)}`);

      case State.NUM_FRAC:
        if (byte >= B_ZERO && byte <= B_NINE) {
          this.numBuf[this.numLen++] = byte;
          return;
        }
        if (byte === B_LOWER_E || byte === B_UPPER_E) {
          this.numBuf[this.numLen++] = byte;
          this.st = State.NUM_ESIGN;
          return;
        }
        this.completeNumber(byte);
        return;

      case State.NUM_ESIGN:
        if (byte === B_PLUS || byte === B_MINUS) {
          this.numBuf[this.numLen++] = byte;
          this.st = State.NUM_EXP;
          return;
        }
        if (byte >= B_ZERO && byte <= B_NINE) {
          this.numBuf[this.numLen++] = byte;
          this.st = State.NUM_EXP;
          return;
        }
        throw new Error(`Invalid number (expected sign or digit after e): 0x${byte.toString(16)}`);

      case State.NUM_EXP:
        if (byte >= B_ZERO && byte <= B_NINE) {
          this.numBuf[this.numLen++] = byte;
          return;
        }
        this.completeNumber(byte);
        return;
    }
  }

  private processPrim(byte: number): void {
    if (byte !== this.primExpected[this.primIdx]!) throw new Error(`Unexpected byte: 0x${byte.toString(16)}`);
    if (++this.primIdx === this.primLen) this.completeValue(this.primVal, this.currentPath);
  }

  private processObjOpen(byte: number): void {
    if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) return;
    if (byte === B_CLOSING_CURLY) {
      this.closeContainer();
      return;
    }
    if (byte === B_DOUBLE_QUOTE) {
      this.strLen = 0;
      this.parsingKey = true;
      this.st = State.STRING;
      return;
    }
    throw new Error(`Expected key or }: 0x${byte.toString(16)}`);
  }

  // After a comma inside an object, only a new key (") is valid — not }.
  private processObjKeyStart(byte: number): void {
    if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) return;
    if (byte === B_DOUBLE_QUOTE) {
      this.strLen = 0;
      this.parsingKey = true;
      this.st = State.STRING;
      return;
    }
    throw new Error(`Expected key: 0x${byte.toString(16)}`);
  }

  private processObjColon(byte: number): void {
    if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) return;
    if (byte === B_COLON) {
      if (this.needsPath) {
        const frame = this.stack[this.stackTop]!;
        this.currentPath = childPath(frame.path, frame.key);
      }
      this.st = State.VALUE;
      return;
    }
    throw new Error(`Expected colon: 0x${byte.toString(16)}`);
  }

  private processObjComma(byte: number): void {
    if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) return;
    if (byte === B_COMMA) {
      this.st = State.OBJ_KEY_START;
      return;
    }
    if (byte === B_CLOSING_CURLY) {
      this.closeContainer();
      return;
    }
    throw new Error(`Expected comma or }: 0x${byte.toString(16)}`);
  }

  private processArrOpen(byte: number): void {
    if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) return;
    if (byte === B_CLOSING_SQ) {
      this.closeContainer();
      return;
    }
    // First element: index is always 0.
    if (this.needsPath) {
      const frame = this.stack[this.stackTop]!;
      this.currentPath = childPath(frame.path, '0');
    }
    this.st = State.VALUE;
    this.processValue(byte);
  }

  private processArrComma(byte: number): void {
    if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) return;
    if (byte === B_COMMA) {
      if (this.needsPath) {
        const frame = this.stack[this.stackTop]!;
        const idx = (frame.value as unknown[]).length;
        this.currentPath = childPath(frame.path, IDX_STR[idx] ?? String(idx));
      }
      this.st = State.VALUE;
      return;
    }
    if (byte === B_CLOSING_SQ) {
      this.closeContainer();
      return;
    }
    throw new Error(`Unexpected byte in array body: 0x${byte.toString(16)}`);
  }

  // ── Central dispatch ───────────────────────────────────────────────────────
  // One switch over an integer state variable. V8 compiles this as a jump
  // table, removing all dynamic dispatch overhead.

  private processByte(byte: number): void {
    switch (this.st) {
      case State.VALUE:
        this.processValue(byte);
        return;
      case State.STRING:
        this.processString(byte);
        return;
      case State.STR_ESC:
        this.processStrEsc(byte);
        return;
      case State.STR_HEX:
        this.processStrHex(byte);
        return;
      case State.STR_UTF8:
        this.processStrUtf8(byte);
        return;
      case State.NUM_NEG:
      case State.NUM_ZERO:
      case State.NUM_INT:
      case State.NUM_DOT:
      case State.NUM_FRAC:
      case State.NUM_ESIGN:
      case State.NUM_EXP:
        this.processNumber(byte);
        return;
      case State.PRIM:
        this.processPrim(byte);
        return;
      case State.OBJ_OPEN:
        this.processObjOpen(byte);
        return;
      case State.OBJ_KEY_START:
        this.processObjKeyStart(byte);
        return;
      case State.OBJ_COLON:
        this.processObjColon(byte);
        return;
      case State.OBJ_COMMA:
        this.processObjComma(byte);
        return;
      case State.ARR_OPEN:
        this.processArrOpen(byte);
        return;
      case State.ARR_COMMA:
        this.processArrComma(byte);
        return;
    }
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  onChunk(chunk: Uint8Array): void {
    for (let i = 0; i < chunk.length; i++) this.processByte(chunk[i]!);
  }

  onDone(): void {
    // Root-level numbers are terminated by the first non-digit byte.
    // At EOF there is none, so we complete the number explicitly here.
    switch (this.st) {
      case State.NUM_ZERO:
      case State.NUM_INT:
      case State.NUM_FRAC:
      case State.NUM_EXP:
        this.completeNumber(undefined);
        break;
    }
    // Reset so the instance can be reused for the next document.
    this.st = State.VALUE;
    this.stackTop = -1;
    this.strLen = 0;
    this.numLen = 0;
  }
}

// ─── Factory (preserves the existing call-site API) ───────────────────────────

export function jsonOverTimeV19(emit: JsonListenerV6): JsonOverTimeV19 {
  return new JsonOverTimeV19(emit);
}
