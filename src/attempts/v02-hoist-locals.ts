import type { JsonValue } from 'type-fest';

export type JsonListenerV6 = (value: JsonValue, path: string) => void;

// ─── Byte constants ──────────────────────────────────────────────────────────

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

const B_AT_SIGN = 0x40;
const B_HEX_LOWER_A = 0x61;
const B_HEX_LOWER_OFFSET = 0x57;
const B_HEX_UPPER_OFFSET = 0x37;

const RUE_BYTES = new Uint8Array([0x72, 0x75, 0x65]);
const ALSE_BYTES = new Uint8Array([0x61, 0x6c, 0x73, 0x65]);
const ULL_BYTES = new Uint8Array([0x75, 0x6c, 0x6c]);

const IDX_STR: string[] = Array.from({ length: 4096 }, (_, i) => String(i));

const SHARED_DECODER = new TextDecoder('utf-8', { fatal: true });

// ─── Parse states ────────────────────────────────────────────────────────────

const enum State {
  VALUE = 0,
  STRING = 1,
  STR_ESC = 2,
  STR_HEX = 3,
  STR_UTF8 = 4,
  NUM_NEG = 5,
  NUM_ZERO = 6,
  NUM_INT = 7,
  NUM_DOT = 8,
  NUM_FRAC = 9,
  NUM_ESIGN = 10,
  NUM_EXP = 11,
  PRIM = 12,
  OBJ_OPEN = 13,
  OBJ_KEY_START = 14,
  OBJ_COLON = 15,
  OBJ_COMMA = 16,
  ARR_OPEN = 17,
  ARR_COMMA = 18,
}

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
// v02 — Hoist `this.*` reads to locals in `onChunk`.
//
// Hot per-byte state (st, strLen, numLen, stackTop, currentPath, parsingKey,
// hex/utf8 counters, prim state) is read into locals at the top of `onChunk`,
// mutated in the loop, and written back at the end. To make hoisting useful,
// the central `processByte` switch and per-state handlers are inlined as case
// bodies — otherwise method calls would force a round-trip through `this.*`
// every iteration.
//
// Helpers called per-value (rather than per-byte) stay as methods:
// `completeValue`, `acquireFrame`, `releaseFrame`, `parseHexDigit`. Locals are
// synced into `this.*` before each call and re-read after.
//
// Terminating-byte re-dispatch (number completion, array first-element) uses
// `i--; continue;` rather than recursion.

export class JsonOverTimeV02 {
  private emit: JsonListenerV6;

  private st: State;
  private parsingKey: boolean;
  private stack: Frame[];
  private stackTop: number;
  private currentPath: string;

  private strBuf: Uint8Array;
  private strLen: number;

  private hexLeft: number;
  private hexNum: number;

  private utf8Left: number;

  private numBuf: Uint8Array;
  private numLen: number;

  private primExpected: Uint8Array;
  private primLen: number;
  private primIdx: number;
  private primVal: boolean | null;

  private pool: Frame[];
  private poolTop: number;

  constructor(emit: JsonListenerV6) {
    this.emit = emit;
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

  // Used only by `onDone` for the EOF-number case. The hot loop inlines the
  // equivalent body; keep this method too so onDone stays simple.
  private completeValue(value: unknown, path: string): void {
    this.emit(value as JsonValue, path);
    if (this.stackTop < 0) {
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

  // ── Public API ─────────────────────────────────────────────────────────────

  onChunk(chunk: Uint8Array): void {
    // Hoist hot per-instance state into locals so V8 can keep them in
    // registers across the loop body and skip the property-load IC checks.
    let st = this.st;
    let strLen = this.strLen;
    let numLen = this.numLen;
    let stackTop = this.stackTop;
    let currentPath = this.currentPath;
    let parsingKey = this.parsingKey;
    let hexLeft = this.hexLeft;
    let hexNum = this.hexNum;
    let utf8Left = this.utf8Left;
    let primExpected = this.primExpected;
    let primLen = this.primLen;
    let primIdx = this.primIdx;
    let primVal = this.primVal;

    const strBuf = this.strBuf;
    const numBuf = this.numBuf;
    const stack = this.stack;
    const emit = this.emit;

    const len = chunk.length;
    for (let i = 0; i < len; i++) {
      const byte = chunk[i]!;
      switch (st) {
        case State.STRING: {
          if (byte === B_DOUBLE_QUOTE) {
            const s = SHARED_DECODER.decode(strBuf.subarray(0, strLen));
            strLen = 0;
            if (parsingKey) {
              stack[stackTop]!.key = s;
              st = State.OBJ_COLON;
            } else {
              emit(s as JsonValue, currentPath);
              if (stackTop < 0) {
                st = State.VALUE;
                currentPath = '';
              } else {
                const frame = stack[stackTop]!;
                if (frame.isArray) {
                  (frame.value as unknown[]).push(s);
                  st = State.ARR_COMMA;
                } else {
                  (frame.value as Record<string, unknown>)[frame.key] = s;
                  st = State.OBJ_COMMA;
                }
              }
            }
            break;
          }
          if (byte === B_BACK_SLASH) {
            st = State.STR_ESC;
            break;
          }
          if (byte & 0x80) {
            strBuf[strLen++] = byte;
            if (byte >= 0xf0) utf8Left = 3;
            else if (byte >= 0xe0) utf8Left = 2;
            else if (byte >= 0xc0) utf8Left = 1;
            else throw new Error(`Invalid byte in UTF8: 0x${byte.toString(16)}`);
            st = State.STR_UTF8;
            break;
          }
          if (byte < B_SPACE) throw new Error(`Unexpected control character: 0x${byte.toString(16)}`);
          strBuf[strLen++] = byte;
          break;
        }

        case State.STR_UTF8: {
          if ((byte & 0xc0) !== 0x80) throw new Error(`Invalid byte in UTF8: 0x${byte.toString(16)}`);
          strBuf[strLen++] = byte;
          if (--utf8Left === 0) st = State.STRING;
          break;
        }

        case State.STR_ESC: {
          switch (byte) {
            case B_DOUBLE_QUOTE:
            case B_BACK_SLASH:
            case B_FORWARD_SLASH:
              strBuf[strLen++] = byte;
              st = State.STRING;
              break;
            case B_LOWER_B:
              strBuf[strLen++] = 0x08;
              st = State.STRING;
              break;
            case B_LOWER_F:
              strBuf[strLen++] = 0x0c;
              st = State.STRING;
              break;
            case B_LOWER_N:
              strBuf[strLen++] = 0x0a;
              st = State.STRING;
              break;
            case B_LOWER_R:
              strBuf[strLen++] = 0x0d;
              st = State.STRING;
              break;
            case B_LOWER_T:
              strBuf[strLen++] = 0x09;
              st = State.STRING;
              break;
            case B_LOWER_U:
              hexLeft = 4;
              hexNum = 0;
              st = State.STR_HEX;
              break;
            default:
              throw new Error('Unexpected escaped string');
          }
          break;
        }

        case State.STR_HEX: {
          hexNum |= this.parseHexDigit(byte) << (--hexLeft * 4);
          if (hexLeft === 0) {
            const cp = hexNum;
            if (cp < 0x80) {
              strBuf[strLen++] = cp;
            } else if (cp < 0x800) {
              strBuf[strLen++] = 0xc0 | (cp >> 6);
              strBuf[strLen++] = 0x80 | (cp & 0x3f);
            } else if (cp < 0x10000) {
              strBuf[strLen++] = 0xe0 | (cp >> 12);
              strBuf[strLen++] = 0x80 | ((cp >> 6) & 0x3f);
              strBuf[strLen++] = 0x80 | (cp & 0x3f);
            } else {
              strBuf[strLen++] = 0xf0 | (cp >> 18);
              strBuf[strLen++] = 0x80 | ((cp >> 12) & 0x3f);
              strBuf[strLen++] = 0x80 | ((cp >> 6) & 0x3f);
              strBuf[strLen++] = 0x80 | (cp & 0x3f);
            }
            hexNum = 0;
            st = State.STRING;
          }
          break;
        }

        case State.VALUE: {
          if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) break;
          if (byte === B_DOUBLE_QUOTE) {
            strLen = 0;
            parsingKey = false;
            st = State.STRING;
            break;
          }
          if (byte === B_OPENING_CURLY) {
            this.stackTop = stackTop;
            stack[++stackTop] = this.acquireFrame(
              false,
              Object.create(null) as Record<string, unknown>,
              currentPath,
            );
            st = State.OBJ_OPEN;
            break;
          }
          if (byte === B_OPENING_SQ) {
            this.stackTop = stackTop;
            stack[++stackTop] = this.acquireFrame(true, [], currentPath);
            st = State.ARR_OPEN;
            break;
          }
          if (byte === B_MINUS) {
            numBuf[0] = B_MINUS;
            numLen = 1;
            st = State.NUM_NEG;
            break;
          }
          if (byte === B_ZERO) {
            numBuf[0] = B_ZERO;
            numLen = 1;
            st = State.NUM_ZERO;
            break;
          }
          if (byte > B_ZERO && byte <= B_NINE) {
            numBuf[0] = byte;
            numLen = 1;
            st = State.NUM_INT;
            break;
          }
          if (byte === B_LOWER_T) {
            primExpected = RUE_BYTES;
            primLen = 3;
            primIdx = 0;
            primVal = true;
            st = State.PRIM;
            break;
          }
          if (byte === B_LOWER_F) {
            primExpected = ALSE_BYTES;
            primLen = 4;
            primIdx = 0;
            primVal = false;
            st = State.PRIM;
            break;
          }
          if (byte === B_LOWER_N) {
            primExpected = ULL_BYTES;
            primLen = 3;
            primIdx = 0;
            primVal = null;
            st = State.PRIM;
            break;
          }
          throw new Error(`Unexpected byte: 0x${byte.toString(16)}`);
        }

        case State.NUM_INT: {
          if (byte >= B_ZERO && byte <= B_NINE) {
            numBuf[numLen++] = byte;
            break;
          }
          if (byte === B_FULL_STOP) {
            numBuf[numLen++] = B_FULL_STOP;
            st = State.NUM_DOT;
            break;
          }
          if (byte === B_LOWER_E || byte === B_UPPER_E) {
            numBuf[numLen++] = byte;
            st = State.NUM_ESIGN;
            break;
          }
          {
            const num = Number(SHARED_DECODER.decode(numBuf.subarray(0, numLen)));
            numLen = 0;
            emit(num as JsonValue, currentPath);
            if (stackTop < 0) {
              st = State.VALUE;
              currentPath = '';
            } else {
              const frame = stack[stackTop]!;
              if (frame.isArray) {
                (frame.value as unknown[]).push(num);
                st = State.ARR_COMMA;
              } else {
                (frame.value as Record<string, unknown>)[frame.key] = num;
                st = State.OBJ_COMMA;
              }
            }
          }
          i--;
          continue;
        }

        case State.NUM_FRAC: {
          if (byte >= B_ZERO && byte <= B_NINE) {
            numBuf[numLen++] = byte;
            break;
          }
          if (byte === B_LOWER_E || byte === B_UPPER_E) {
            numBuf[numLen++] = byte;
            st = State.NUM_ESIGN;
            break;
          }
          {
            const num = Number(SHARED_DECODER.decode(numBuf.subarray(0, numLen)));
            numLen = 0;
            emit(num as JsonValue, currentPath);
            if (stackTop < 0) {
              st = State.VALUE;
              currentPath = '';
            } else {
              const frame = stack[stackTop]!;
              if (frame.isArray) {
                (frame.value as unknown[]).push(num);
                st = State.ARR_COMMA;
              } else {
                (frame.value as Record<string, unknown>)[frame.key] = num;
                st = State.OBJ_COMMA;
              }
            }
          }
          i--;
          continue;
        }

        case State.NUM_EXP: {
          if (byte >= B_ZERO && byte <= B_NINE) {
            numBuf[numLen++] = byte;
            break;
          }
          {
            const num = Number(SHARED_DECODER.decode(numBuf.subarray(0, numLen)));
            numLen = 0;
            emit(num as JsonValue, currentPath);
            if (stackTop < 0) {
              st = State.VALUE;
              currentPath = '';
            } else {
              const frame = stack[stackTop]!;
              if (frame.isArray) {
                (frame.value as unknown[]).push(num);
                st = State.ARR_COMMA;
              } else {
                (frame.value as Record<string, unknown>)[frame.key] = num;
                st = State.OBJ_COMMA;
              }
            }
          }
          i--;
          continue;
        }

        case State.NUM_NEG: {
          if (byte === B_ZERO) {
            numBuf[numLen++] = B_ZERO;
            st = State.NUM_ZERO;
            break;
          }
          if (byte > B_ZERO && byte <= B_NINE) {
            numBuf[numLen++] = byte;
            st = State.NUM_INT;
            break;
          }
          throw new Error(`Invalid number: 0x${byte.toString(16)}`);
        }

        case State.NUM_ZERO: {
          if (byte === B_FULL_STOP) {
            numBuf[numLen++] = B_FULL_STOP;
            st = State.NUM_DOT;
            break;
          }
          if (byte === B_LOWER_E || byte === B_UPPER_E) {
            numBuf[numLen++] = byte;
            st = State.NUM_ESIGN;
            break;
          }
          {
            const num = Number(SHARED_DECODER.decode(numBuf.subarray(0, numLen)));
            numLen = 0;
            emit(num as JsonValue, currentPath);
            if (stackTop < 0) {
              st = State.VALUE;
              currentPath = '';
            } else {
              const frame = stack[stackTop]!;
              if (frame.isArray) {
                (frame.value as unknown[]).push(num);
                st = State.ARR_COMMA;
              } else {
                (frame.value as Record<string, unknown>)[frame.key] = num;
                st = State.OBJ_COMMA;
              }
            }
          }
          i--;
          continue;
        }

        case State.NUM_DOT: {
          if (byte >= B_ZERO && byte <= B_NINE) {
            numBuf[numLen++] = byte;
            st = State.NUM_FRAC;
            break;
          }
          throw new Error(`Invalid number (expected digit after .): 0x${byte.toString(16)}`);
        }

        case State.NUM_ESIGN: {
          if (byte === B_PLUS || byte === B_MINUS) {
            numBuf[numLen++] = byte;
            st = State.NUM_EXP;
            break;
          }
          if (byte >= B_ZERO && byte <= B_NINE) {
            numBuf[numLen++] = byte;
            st = State.NUM_EXP;
            break;
          }
          throw new Error(`Invalid number (expected sign or digit after e): 0x${byte.toString(16)}`);
        }

        case State.PRIM: {
          if (byte !== primExpected[primIdx]!) throw new Error(`Unexpected byte: 0x${byte.toString(16)}`);
          if (++primIdx === primLen) {
            const v = primVal;
            emit(v as JsonValue, currentPath);
            if (stackTop < 0) {
              st = State.VALUE;
              currentPath = '';
            } else {
              const frame = stack[stackTop]!;
              if (frame.isArray) {
                (frame.value as unknown[]).push(v);
                st = State.ARR_COMMA;
              } else {
                (frame.value as Record<string, unknown>)[frame.key] = v;
                st = State.OBJ_COMMA;
              }
            }
          }
          break;
        }

        case State.OBJ_OPEN: {
          if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) break;
          if (byte === B_CLOSING_CURLY) {
            const frame = stack[stackTop--]!;
            const value = frame.value;
            const path = frame.path;
            this.releaseFrame(frame);
            emit(value as JsonValue, path);
            if (stackTop < 0) {
              st = State.VALUE;
              currentPath = '';
            } else {
              const parent = stack[stackTop]!;
              if (parent.isArray) {
                (parent.value as unknown[]).push(value);
                st = State.ARR_COMMA;
              } else {
                (parent.value as Record<string, unknown>)[parent.key] = value;
                st = State.OBJ_COMMA;
              }
            }
            break;
          }
          if (byte === B_DOUBLE_QUOTE) {
            strLen = 0;
            parsingKey = true;
            st = State.STRING;
            break;
          }
          throw new Error(`Expected key or }: 0x${byte.toString(16)}`);
        }

        case State.OBJ_KEY_START: {
          if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) break;
          if (byte === B_DOUBLE_QUOTE) {
            strLen = 0;
            parsingKey = true;
            st = State.STRING;
            break;
          }
          throw new Error(`Expected key: 0x${byte.toString(16)}`);
        }

        case State.OBJ_COLON: {
          if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) break;
          if (byte === B_COLON) {
            const frame = stack[stackTop]!;
            currentPath = childPath(frame.path, frame.key);
            st = State.VALUE;
            break;
          }
          throw new Error(`Expected colon: 0x${byte.toString(16)}`);
        }

        case State.OBJ_COMMA: {
          if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) break;
          if (byte === B_COMMA) {
            st = State.OBJ_KEY_START;
            break;
          }
          if (byte === B_CLOSING_CURLY) {
            const frame = stack[stackTop--]!;
            const value = frame.value;
            const path = frame.path;
            this.releaseFrame(frame);
            emit(value as JsonValue, path);
            if (stackTop < 0) {
              st = State.VALUE;
              currentPath = '';
            } else {
              const parent = stack[stackTop]!;
              if (parent.isArray) {
                (parent.value as unknown[]).push(value);
                st = State.ARR_COMMA;
              } else {
                (parent.value as Record<string, unknown>)[parent.key] = value;
                st = State.OBJ_COMMA;
              }
            }
            break;
          }
          throw new Error(`Expected comma or }: 0x${byte.toString(16)}`);
        }

        case State.ARR_OPEN: {
          if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) break;
          if (byte === B_CLOSING_SQ) {
            const frame = stack[stackTop--]!;
            const value = frame.value;
            const path = frame.path;
            this.releaseFrame(frame);
            emit(value as JsonValue, path);
            if (stackTop < 0) {
              st = State.VALUE;
              currentPath = '';
            } else {
              const parent = stack[stackTop]!;
              if (parent.isArray) {
                (parent.value as unknown[]).push(value);
                st = State.ARR_COMMA;
              } else {
                (parent.value as Record<string, unknown>)[parent.key] = value;
                st = State.OBJ_COMMA;
              }
            }
            break;
          }
          {
            const frame = stack[stackTop]!;
            currentPath = childPath(frame.path, '0');
            st = State.VALUE;
          }
          i--;
          continue;
        }

        case State.ARR_COMMA: {
          if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) break;
          if (byte === B_COMMA) {
            const frame = stack[stackTop]!;
            const idx = (frame.value as unknown[]).length;
            currentPath = childPath(frame.path, IDX_STR[idx] ?? String(idx));
            st = State.VALUE;
            break;
          }
          if (byte === B_CLOSING_SQ) {
            const frame = stack[stackTop--]!;
            const value = frame.value;
            const path = frame.path;
            this.releaseFrame(frame);
            emit(value as JsonValue, path);
            if (stackTop < 0) {
              st = State.VALUE;
              currentPath = '';
            } else {
              const parent = stack[stackTop]!;
              if (parent.isArray) {
                (parent.value as unknown[]).push(value);
                st = State.ARR_COMMA;
              } else {
                (parent.value as Record<string, unknown>)[parent.key] = value;
                st = State.OBJ_COMMA;
              }
            }
            break;
          }
          throw new Error(`Unexpected byte in array body: 0x${byte.toString(16)}`);
        }
      }
    }

    // Write back to instance.
    this.st = st;
    this.strLen = strLen;
    this.numLen = numLen;
    this.stackTop = stackTop;
    this.currentPath = currentPath;
    this.parsingKey = parsingKey;
    this.hexLeft = hexLeft;
    this.hexNum = hexNum;
    this.utf8Left = utf8Left;
    this.primExpected = primExpected;
    this.primLen = primLen;
    this.primIdx = primIdx;
    this.primVal = primVal;
  }

  onDone(): void {
    switch (this.st) {
      case State.NUM_ZERO:
      case State.NUM_INT:
      case State.NUM_FRAC:
      case State.NUM_EXP: {
        const num = Number(SHARED_DECODER.decode(this.numBuf.subarray(0, this.numLen)));
        this.numLen = 0;
        this.completeValue(num, this.currentPath);
        break;
      }
    }
    this.st = State.VALUE;
    this.stackTop = -1;
    this.strLen = 0;
    this.numLen = 0;
  }
}

// ─── Factory ──────────────────────────────────────────────────────────────────

export function jsonOverTimeV02(emit: JsonListenerV6): JsonOverTimeV02 {
  return new JsonOverTimeV02(emit);
}
