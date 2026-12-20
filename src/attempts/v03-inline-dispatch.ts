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

const SHARED_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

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

// Cold throw helpers — kept off the hot path so throw sites don't deopt the
// inlined onChunk function.

function throwUnexpectedByte(byte: number): never {
  throw new Error(`Unexpected byte: 0x${byte.toString(16)}`);
}
function throwInvalidNumber(byte: number): never {
  throw new Error(`Invalid number: 0x${byte.toString(16)}`);
}
function throwInvalidNumberDot(byte: number): never {
  throw new Error(`Invalid number (expected digit after .): 0x${byte.toString(16)}`);
}
function throwInvalidNumberExp(byte: number): never {
  throw new Error(`Invalid number (expected sign or digit after e): 0x${byte.toString(16)}`);
}
function throwInvalidUtf8(byte: number): never {
  throw new Error(`Invalid byte in UTF8: 0x${byte.toString(16)}`);
}
function throwUnexpectedControl(byte: number): never {
  throw new Error(`Unexpected control character: 0x${byte.toString(16)}`);
}
function throwUnexpectedEscape(): never {
  throw new Error('Unexpected escaped string');
}
function throwExpectedKeyOrClose(byte: number): never {
  throw new Error(`Expected key or }: 0x${byte.toString(16)}`);
}
function throwExpectedKey(byte: number): never {
  throw new Error(`Expected key: 0x${byte.toString(16)}`);
}
function throwExpectedColon(byte: number): never {
  throw new Error(`Expected colon: 0x${byte.toString(16)}`);
}
function throwExpectedCommaOrClose(byte: number): never {
  throw new Error(`Expected comma or }: 0x${byte.toString(16)}`);
}
function throwUnexpectedArrayByte(byte: number): never {
  throw new Error(`Unexpected byte in array body: 0x${byte.toString(16)}`);
}
function throwExpectedHex(byte: number): never {
  throw new Error(`Expected hex char in string hex escape: 0x${byte.toString(16)}`);
}

// ─── Parser class ─────────────────────────────────────────────────────────────

export class JsonOverTimeV03 {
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

  // ── Helpers (kept as methods) ──────────────────────────────────────────────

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

  private parseHexDigit(b: number): number {
    if (b >= B_ZERO && b < B_AT_SIGN) return b - B_ZERO;
    if (b >= B_HEX_LOWER_A && b <= B_LOWER_F) return b - B_HEX_LOWER_OFFSET;
    if (b >= B_UPPER_A && b <= B_UPPER_F) return b - B_HEX_UPPER_OFFSET;
    throwExpectedHex(b);
  }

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

  private closeContainer(): void {
    const frame = this.stack[this.stackTop--]!;
    const value = frame.value;
    const path = frame.path;
    this.releaseFrame(frame);
    this.completeValue(value, path);
  }

  // No terminating-byte argument: caller does i-- to re-dispatch in the new state.
  private completeNumber(): void {
    const num = Number(SHARED_DECODER.decode(this.numBuf.subarray(0, this.numLen)));
    this.numLen = 0;
    this.completeValue(num, this.currentPath);
  }

  // ── Public API ─────────────────────────────────────────────────────────────
  // Per-state handlers are folded directly into the dispatch switch — one
  // function frame per chunk instead of two per byte. Number / array-open
  // states that previously re-entered processByte use `i--` so the for-loop
  // re-dispatches the same byte against the freshly-set state.

  onChunk(chunk: Uint8Array): void {
    for (let i = 0; i < chunk.length; i++) {
      const byte = chunk[i]!;
      switch (this.st) {
        case State.VALUE: {
          if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) break;
          if (byte === B_DOUBLE_QUOTE) {
            this.strLen = 0;
            this.parsingKey = false;
            this.st = State.STRING;
            break;
          }
          if (byte === B_OPENING_CURLY) {
            this.stack[++this.stackTop] = this.acquireFrame(
              false,
              Object.create(null) as Record<string, unknown>,
              this.currentPath,
            );
            this.st = State.OBJ_OPEN;
            break;
          }
          if (byte === B_OPENING_SQ) {
            this.stack[++this.stackTop] = this.acquireFrame(true, [], this.currentPath);
            this.st = State.ARR_OPEN;
            break;
          }
          if (byte === B_MINUS) {
            this.numBuf[0] = B_MINUS;
            this.numLen = 1;
            this.st = State.NUM_NEG;
            break;
          }
          if (byte === B_ZERO) {
            this.numBuf[0] = B_ZERO;
            this.numLen = 1;
            this.st = State.NUM_ZERO;
            break;
          }
          if (byte > B_ZERO && byte <= B_NINE) {
            this.numBuf[0] = byte;
            this.numLen = 1;
            this.st = State.NUM_INT;
            break;
          }
          if (byte === B_LOWER_T) {
            this.primExpected = RUE_BYTES;
            this.primLen = 3;
            this.primIdx = 0;
            this.primVal = true;
            this.st = State.PRIM;
            break;
          }
          if (byte === B_LOWER_F) {
            this.primExpected = ALSE_BYTES;
            this.primLen = 4;
            this.primIdx = 0;
            this.primVal = false;
            this.st = State.PRIM;
            break;
          }
          if (byte === B_LOWER_N) {
            this.primExpected = ULL_BYTES;
            this.primLen = 3;
            this.primIdx = 0;
            this.primVal = null;
            this.st = State.PRIM;
            break;
          }
          throwUnexpectedByte(byte);
        }
        case State.STRING: {
          if (byte === B_DOUBLE_QUOTE) {
            const s = SHARED_DECODER.decode(this.strBuf.subarray(0, this.strLen));
            this.strLen = 0;
            if (this.parsingKey) {
              this.stack[this.stackTop]!.key = s;
              this.st = State.OBJ_COLON;
            } else {
              this.completeValue(s, this.currentPath);
            }
            break;
          }
          if (byte === B_BACK_SLASH) {
            this.st = State.STR_ESC;
            break;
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
              throwInvalidUtf8(byte);
            }
            this.st = State.STR_UTF8;
            break;
          }
          if (byte < B_SPACE) throwUnexpectedControl(byte);
          this.strBuf[this.strLen++] = byte;
          break;
        }
        case State.STR_ESC: {
          switch (byte) {
            case B_DOUBLE_QUOTE:
            case B_BACK_SLASH:
            case B_FORWARD_SLASH:
              this.strBuf[this.strLen++] = byte;
              this.st = State.STRING;
              break;
            case B_LOWER_B:
              this.strBuf[this.strLen++] = 0x08;
              this.st = State.STRING;
              break;
            case B_LOWER_F:
              this.strBuf[this.strLen++] = 0x0c;
              this.st = State.STRING;
              break;
            case B_LOWER_N:
              this.strBuf[this.strLen++] = 0x0a;
              this.st = State.STRING;
              break;
            case B_LOWER_R:
              this.strBuf[this.strLen++] = 0x0d;
              this.st = State.STRING;
              break;
            case B_LOWER_T:
              this.strBuf[this.strLen++] = 0x09;
              this.st = State.STRING;
              break;
            case B_LOWER_U:
              this.hexLeft = 4;
              this.hexNum = 0;
              this.st = State.STR_HEX;
              break;
            default:
              throwUnexpectedEscape();
          }
          break;
        }
        case State.STR_HEX: {
          this.hexNum |= this.parseHexDigit(byte) << (--this.hexLeft * 4);
          if (this.hexLeft === 0) {
            this.writeCodePoint(this.hexNum);
            this.hexNum = 0;
            this.st = State.STRING;
          }
          break;
        }
        case State.STR_UTF8: {
          if ((byte & 0xc0) !== 0x80) throwInvalidUtf8(byte);
          this.strBuf[this.strLen++] = byte;
          if (--this.utf8Left === 0) this.st = State.STRING;
          break;
        }
        case State.NUM_NEG: {
          if (byte === B_ZERO) {
            this.numBuf[this.numLen++] = B_ZERO;
            this.st = State.NUM_ZERO;
            break;
          }
          if (byte > B_ZERO && byte <= B_NINE) {
            this.numBuf[this.numLen++] = byte;
            this.st = State.NUM_INT;
            break;
          }
          throwInvalidNumber(byte);
        }
        case State.NUM_ZERO: {
          if (byte === B_FULL_STOP) {
            this.numBuf[this.numLen++] = B_FULL_STOP;
            this.st = State.NUM_DOT;
            break;
          }
          if (byte === B_LOWER_E || byte === B_UPPER_E) {
            this.numBuf[this.numLen++] = byte;
            this.st = State.NUM_ESIGN;
            break;
          }
          this.completeNumber();
          i--;
          break;
        }
        case State.NUM_INT: {
          if (byte >= B_ZERO && byte <= B_NINE) {
            this.numBuf[this.numLen++] = byte;
            break;
          }
          if (byte === B_FULL_STOP) {
            this.numBuf[this.numLen++] = B_FULL_STOP;
            this.st = State.NUM_DOT;
            break;
          }
          if (byte === B_LOWER_E || byte === B_UPPER_E) {
            this.numBuf[this.numLen++] = byte;
            this.st = State.NUM_ESIGN;
            break;
          }
          this.completeNumber();
          i--;
          break;
        }
        case State.NUM_DOT: {
          if (byte >= B_ZERO && byte <= B_NINE) {
            this.numBuf[this.numLen++] = byte;
            this.st = State.NUM_FRAC;
            break;
          }
          throwInvalidNumberDot(byte);
        }
        case State.NUM_FRAC: {
          if (byte >= B_ZERO && byte <= B_NINE) {
            this.numBuf[this.numLen++] = byte;
            break;
          }
          if (byte === B_LOWER_E || byte === B_UPPER_E) {
            this.numBuf[this.numLen++] = byte;
            this.st = State.NUM_ESIGN;
            break;
          }
          this.completeNumber();
          i--;
          break;
        }
        case State.NUM_ESIGN: {
          if (byte === B_PLUS || byte === B_MINUS) {
            this.numBuf[this.numLen++] = byte;
            this.st = State.NUM_EXP;
            break;
          }
          if (byte >= B_ZERO && byte <= B_NINE) {
            this.numBuf[this.numLen++] = byte;
            this.st = State.NUM_EXP;
            break;
          }
          throwInvalidNumberExp(byte);
        }
        case State.NUM_EXP: {
          if (byte >= B_ZERO && byte <= B_NINE) {
            this.numBuf[this.numLen++] = byte;
            break;
          }
          this.completeNumber();
          i--;
          break;
        }
        case State.PRIM: {
          if (byte !== this.primExpected[this.primIdx]!) throwUnexpectedByte(byte);
          if (++this.primIdx === this.primLen) this.completeValue(this.primVal, this.currentPath);
          break;
        }
        case State.OBJ_OPEN: {
          if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) break;
          if (byte === B_CLOSING_CURLY) {
            this.closeContainer();
            break;
          }
          if (byte === B_DOUBLE_QUOTE) {
            this.strLen = 0;
            this.parsingKey = true;
            this.st = State.STRING;
            break;
          }
          throwExpectedKeyOrClose(byte);
        }
        case State.OBJ_KEY_START: {
          if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) break;
          if (byte === B_DOUBLE_QUOTE) {
            this.strLen = 0;
            this.parsingKey = true;
            this.st = State.STRING;
            break;
          }
          throwExpectedKey(byte);
        }
        case State.OBJ_COLON: {
          if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) break;
          if (byte === B_COLON) {
            const frame = this.stack[this.stackTop]!;
            this.currentPath = childPath(frame.path, frame.key);
            this.st = State.VALUE;
            break;
          }
          throwExpectedColon(byte);
        }
        case State.OBJ_COMMA: {
          if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) break;
          if (byte === B_COMMA) {
            this.st = State.OBJ_KEY_START;
            break;
          }
          if (byte === B_CLOSING_CURLY) {
            this.closeContainer();
            break;
          }
          throwExpectedCommaOrClose(byte);
        }
        case State.ARR_OPEN: {
          if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) break;
          if (byte === B_CLOSING_SQ) {
            this.closeContainer();
            break;
          }
          const frame = this.stack[this.stackTop]!;
          this.currentPath = childPath(frame.path, '0');
          this.st = State.VALUE;
          i--;
          break;
        }
        case State.ARR_COMMA: {
          if (byte === B_SPACE || byte === B_TAB || byte === B_NEWLINE || byte === B_RETURN) break;
          if (byte === B_COMMA) {
            const frame = this.stack[this.stackTop]!;
            const idx = (frame.value as unknown[]).length;
            this.currentPath = childPath(frame.path, IDX_STR[idx] ?? String(idx));
            this.st = State.VALUE;
            break;
          }
          if (byte === B_CLOSING_SQ) {
            this.closeContainer();
            break;
          }
          throwUnexpectedArrayByte(byte);
        }
      }
    }
  }

  onDone(): void {
    switch (this.st) {
      case State.NUM_ZERO:
      case State.NUM_INT:
      case State.NUM_FRAC:
      case State.NUM_EXP:
        this.completeNumber();
        break;
    }
    this.st = State.VALUE;
    this.stackTop = -1;
    this.strLen = 0;
    this.numLen = 0;
  }
}

export function jsonOverTimeV03(emit: JsonListenerV6): JsonOverTimeV03 {
  return new JsonOverTimeV03(emit);
}
