import type { JsonObject, JsonValue } from 'type-fest';
import { Utf8Decoder } from './utf8.js';

export interface JsonParser {
  onChunk(bytes: Uint8Array): void;
  onDone(): void;
}

export type JsonListener = (value: JsonValue, path: string) => void;
export type ValueListener = (value: JsonValue) => void;

type Listener =
  | { paths: true; emit: JsonListener }
  | { paths: false; emit: ValueListener; emitBatch?: (items: JsonValue[]) => void };

/** Match every array element. Strings always denote literal object keys. */
export const EACH = Symbol('each');
type Segment = string | typeof EACH;
export type Selector = readonly Segment[] | readonly [...Segment[], PickFields];

export class PickFields {
  readonly maxLength: number;
  readonly #names: Set<string>;
  readonly #small?: readonly string[];

  constructor(keys: string[]) {
    if (!keys.length || keys.some((key) => typeof key !== 'string')) throw new TypeError('Expected property names');
    this.#names = new Set(keys);
    if (this.#names.size <= 3 && !this.#names.has('__proto__')) this.#small = [...this.#names];
    this.maxLength = keys.reduce((max, key) => Math.max(max, key.length), 0);
    Object.freeze(this);
  }

  has(key: string): boolean {
    return this.#names.has(key);
  }

  project(row: JsonObject): JsonObject {
    const result: JsonObject = {};
    // Separate access sites let the engine specialize each property lookup.
    // Keep __proto__ on the explicit data-property path below.
    const keys = this.#small;
    if (keys) {
      const a = keys[0]!;
      const b = keys[1];
      const c = keys[2];
      if (Object.hasOwn(row, a)) result[a] = row[a]!;
      if (b !== undefined && Object.hasOwn(row, b)) result[b] = row[b]!;
      if (c !== undefined && Object.hasOwn(row, c)) result[c] = row[c]!;
      return result;
    }
    for (const key of this.#names) {
      if (!Object.hasOwn(row, key)) continue;
      if (key === '__proto__') {
        Object.defineProperty(result, key, { value: row[key], enumerable: true, writable: true, configurable: true });
      } else result[key] = row[key]!;
    }
    return result;
  }
}

/** Final selector segment. Emit one object containing the requested own properties. */
export function pick(first: string, ...rest: string[]): PickFields {
  return new PickFields([first, ...rest]);
}

export const WINDOW_BYTES = 64 * 1024;

export interface SelectorOptions {
  /** Limit each selected JSON value to this many UTF-16 code units. */
  maxChars?: number;
  /** Upper bound on input bytes decoded together, default 64 KiB. */
  maxWindowBytes?: number;
}

/** @internal Also bounds the optional read-ahead buffer used by stream adapters. */
export function windowLimit(bytes = WINDOW_BYTES): number {
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > 1024 * 1024)
    throw new RangeError('Expected maxWindowBytes between 1 and 1048576');
  return bytes;
}

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const OPEN_BRACE = 0x7b;
const CLOSE_BRACE = 0x7d;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACKET = 0x5d;
// oxlint-disable-next-line no-control-regex -- JSON forbids unescaped U+0000 through U+001F.
const STRING_SPECIAL = /["\\\x00-\x1f]/;

// Match at the current value only. Each item must end in a real comma,
// so a split number or an escaped string stays with the incremental parser.
// Limit repetition to bound the regex engine's stack on dense arrays.
const PRIMITIVE_ITEMS =
  // oxlint-disable-next-line no-control-regex -- Exclude every unescaped JSON control character.
  /(?:(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|"[^"\\\x00-\x1f]*"),[ \t\r\n]*){1,128}/y;

const enum Expect {
  Value,
  End,
  FirstKey,
  Key,
  Colon,
  FirstElement,
  Delimiter,
}

const enum Token {
  None,
  String,
  Escape,
  Hex,
  SelectedString,
  SelectedEscape,
  Keyword,
  // All numeric states must follow Keyword.
  Minus,
  Zero,
  Integer,
  Dot,
  Fraction,
  ExponentStart,
  ExponentSign,
  Exponent,
}

interface Frame {
  array: boolean;
  index: number;
  matches: boolean;
  key: string | PickFields | undefined; // Only set on objects along the requested path.
  path: string;
}

/**
 * Emit matching values in source order without retaining the root document.
 * Reuse after onDone() succeeds. Discard the parser on any error.
 * maxChars bounds one match's JSON source in UTF-16 code units.
 */
export function selectJson(selector: Selector, emit: JsonListener, options?: number | SelectorOptions): JsonParser {
  return createParser(selector, { paths: true, emit }, options);
}

/** Emit exactly one argument per match, skipping path construction. */
export function selectValues(selector: Selector, emit: ValueListener, options?: number | SelectorOptions): JsonParser {
  return createParser(selector, { paths: false, emit }, options);
}

/** @internal The stream adapter can take ownership of a validated native batch. */
export function createParser(
  selector: Selector,
  listener: Listener,
  options: number | SelectorOptions = {},
): JsonParser {
  if (!Array.isArray(selector)) throw new TypeError('Expected an array of property names or EACH');
  for (let i = 0; i < selector.length; i++) {
    const segment = selector[i];
    if (typeof segment === 'string' || segment === EACH) continue;
    if (i === selector.length - 1 && segment instanceof PickFields) continue;
    throw new TypeError('Expected a property name, EACH or a final pick()');
  }
  if (typeof listener.emit !== 'function') throw new TypeError('Expected a listener');
  const { maxChars = 1024 * 1024, maxWindowBytes } = typeof options === 'number' ? { maxChars: options } : options;
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) throw new RangeError('Invalid maxChars');
  return new SliceParser([...selector], listener, maxChars, windowLimit(maxWindowBytes));
}

class SliceParser {
  private readonly decoder = new Utf8Decoder();
  private readonly frames: Frame[] = [];
  private depth = 0;
  private expect = Expect.Value;
  private token = Token.None;
  private remaining = 0;
  private keyword = '';
  private open = 0;
  private readonly projection?: { key: string; pattern: RegExp };
  private readonly fields?: PickFields;
  private picked?: JsonObject;
  private field = '';
  private readonly batchDepth: number;
  private separator = '';
  private retryDelay = 0;
  private skipWindows = 0;
  private isKey = false;
  private escaped = false;

  // At most one span is live: a candidate key or a selected value. A span
  // crossing a window boundary owns only the text scanned so far.
  private start = -1;
  private prefix = '';
  private pieces = 0;
  private fragments?: string[];
  private buffered = 0;
  private path = '';

  constructor(
    private readonly selector: readonly (Segment | PickFields)[],
    private readonly listener: Listener,
    private readonly maxChars: number,
    private readonly windowBytes: number,
  ) {
    // Batch whole array elements, picked objects or one literal property per element.
    // Exclude keys with alternate JSON spellings. Unicode escapes are
    // checked separately in each batch.
    const key = selector.at(-1);
    if (key instanceof PickFields) this.fields = key;
    if (selector.at(-2) === EACH && typeof key === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(key)) {
      // Only dot is special in a regexp within the allowed alphabet.
      // Require the colon so a string value equal to the key doesn't count.
      this.projection = { key, pattern: new RegExp('"' + key.replaceAll('.', '\\.') + '"\\s*:', 'g') };
    }
    const projectRows = this.projection || (this.fields && selector.at(-2) === EACH);
    this.batchDepth = key === EACH ? selector.length : projectRows ? selector.length - 1 : 0;
  }

  onChunk(bytes: Uint8Array): void {
    for (let i = 0; i < bytes.length; i += this.windowBytes) {
      const part = bytes.length <= this.windowBytes ? bytes : bytes.subarray(i, i + this.windowBytes);
      const text = this.decoder.decode(part);
      if (text) this.scan(text);
    }
  }

  onDone(): void {
    this.decoder.finish();
    if (this.token >= Token.Minus) this.endNumber('', 0);
    if (this.open || this.token !== Token.None || this.expect !== Expect.End) throw new SyntaxError('Incomplete JSON');
    this.expect = Expect.Value;
    this.separator = '';
    this.retryDelay = this.skipWindows = 0;
  }

  // Only locate the end of a selected string or container. JSON.parse
  // validates the entire slice, including every escape, before delivery.
  private scanSelected(text: string, i: number): number {
    let open = this.open;
    let quoted = this.token !== Token.None;
    if (this.token === Token.SelectedEscape) i++; // Escaped by the previous window.
    while (i < text.length) {
      if (quoted) {
        const quote = text.indexOf('"', i);
        const end = quote < 0 ? text.length : quote;
        // An odd run of backslashes escapes the quote (or next window's
        // first character). Pairs of backslashes cancel one another.
        let pos = end;
        while (pos > i && text.charCodeAt(pos - 1) === BACKSLASH) pos--;
        const escaped = (end - pos) % 2 !== 0;
        if (quote < 0) {
          this.open = open;
          this.token = escaped ? Token.SelectedEscape : Token.SelectedString;
          return end;
        }
        quoted = escaped;
        i = quote + 1;
        if (!open && !quoted) break; // A standalone string.
      } else {
        const code = text.charCodeAt(i++);
        if (code === QUOTE) quoted = true;
        else if (code === OPEN_BRACE || code === OPEN_BRACKET) open++;
        else if ((code === CLOSE_BRACE || code === CLOSE_BRACKET) && --open === 0) break;
      }
    }
    this.open = open;
    this.token = quoted ? Token.SelectedString : Token.None;
    if (!open && !quoted) this.complete(text, i);
    return i;
  }

  private scan(text: string): void {
    let i = 0;
    // A key or skipped string that spans windows can have a long plain
    // prefix. Resume validation at the first quote, escape or control.
    if (this.token === Token.String && text.length >= 64) {
      i = text.search(STRING_SPECIAL);
      if (i < 0) i = text.length;
    }
    // One speculative parse per window keeps work linear on irregular input.
    // In short windows only batch primitives selected by a final EACH.
    const short = text.length < 512;
    let canBatch = this.batchDepth > 0 && (!short || (text.length >= 64 && this.batchDepth === this.selector.length));
    if (canBatch && this.skipWindows > 0) {
      this.skipWindows--;
      canBatch = false;
    }
    // A selected array element may already have begun in a previous window.
    // Limit the prefix to the new input length so failed guesses stay linear.
    if (
      canBatch &&
      !short &&
      this.open &&
      this.depth === this.batchDepth &&
      this.separator &&
      this.buffered <= text.length
    ) {
      const frame = this.frames[this.depth - 1]!;
      const end = text.lastIndexOf(this.separator);
      if (frame.index > 1 && end > 0 && this.buffered + end <= Math.min(this.maxChars, this.windowBytes)) {
        canBatch = false;
        const values = parseBatch(this.prefix + (this.fragments?.join('') ?? '') + text.slice(0, end));
        if (values) {
          this.resetSpan();
          this.open = 0;
          this.token = Token.None;
          this.expect = Expect.Delimiter;
          frame.index--; // begin() already counted the partial element.
          this.deliverBatch(values, frame);
          i = end;
        }
      }
    }
    while (i < text.length) {
      if (this.open || this.token === Token.SelectedString || this.token === Token.SelectedEscape) {
        i = this.scanSelected(text, i);
        continue;
      }
      if (this.token === Token.String) {
        // No substring allocation for skipped strings.
        let end = i;
        while (end < text.length) {
          const b = text.charCodeAt(end);
          if (b === QUOTE || b === BACKSLASH || b < 32) break;
          end++;
        }
        if (end === text.length) break;
        i = end + 1;
        const stop = text.charCodeAt(end);
        if (stop === QUOTE) {
          this.token = Token.None;
          if (this.isKey) i = this.endKey(text, i);
          else this.complete(text, i);
        } else if (stop === BACKSLASH) {
          this.escaped = true;
          this.token = Token.Escape;
        } else throw new SyntaxError('Unescaped control character');
        continue;
      }
      if (this.token >= Token.Minus) {
        while (i < text.length && this.numberChar(text[i]!)) {
          i++;
          // The first digit after a sign, dot or exponent changes state.
          // Further digits in a run cannot, except after a leading zero.
          if (this.token === Token.Integer || this.token === Token.Fraction || this.token === Token.Exponent) {
            while (i < text.length && isDigit(text.charCodeAt(i))) i++;
          }
        }
        if (i < text.length) this.endNumber(text, i); // Revisit the delimiter.
        continue;
      }
      const c = text[i]!;
      if (this.token === Token.Escape) {
        if (c === 'u') {
          this.remaining = 4;
          this.token = Token.Hex;
        } else if ('"\\/bfnrt'.includes(c)) this.token = Token.String;
        else throw new SyntaxError('Invalid escape');
        i++;
        continue;
      }
      if (this.token === Token.Hex) {
        if (!/[0-9a-fA-F]/.test(c)) throw new SyntaxError('Invalid hex digit');
        if (--this.remaining === 0) this.token = Token.String;
        i++;
        continue;
      }
      if (this.token === Token.Keyword) {
        do {
          if (text[i++] !== this.keyword[this.keyword.length - this.remaining])
            throw new SyntaxError('Invalid literal');
        } while (--this.remaining && i < text.length);
        if (!this.remaining) this.complete(text, i);
        continue;
      }
      if (c === ' ' || c === '\n' || c === '\r' || c === '\t') {
        // Consume indentation without dispatching each space separately.
        do {
          i++;
        } while (i < text.length && text.charCodeAt(i) === 32);
        continue;
      }
      switch (this.expect) {
        case Expect.FirstKey:
        case Expect.Key:
          if (c === '}' && this.expect === Expect.FirstKey) {
            this.depth--;
            this.complete(text, ++i);
            break;
          }
          if (c !== '"') throw new SyntaxError('Expected object key');
          this.isKey = true;
          this.escaped = false;
          this.token = Token.String;
          if (this.frames[this.depth - 1]!.key !== undefined) {
            this.start = i;
          }
          i++;
          break;
        case Expect.Colon:
          if (c !== ':') throw new SyntaxError('Expected colon');
          this.expect = Expect.Value;
          i++;
          break;
        case Expect.Delimiter: {
          const array = this.frames[this.depth - 1]!.array;
          if (c === ',') this.expect = array ? Expect.Value : Expect.Key;
          else if (c === (array ? ']' : '}')) {
            this.depth--;
            this.complete(text, i + 1);
          } else throw new SyntaxError('Expected comma or closing bracket');
          i++;
          break;
        }
        case Expect.FirstElement:
        case Expect.Value:
          if (c === ']' && this.expect === Expect.FirstElement) {
            this.depth--;
            this.complete(text, ++i);
          } else {
            if (canBatch && this.depth === this.batchDepth) {
              const frame = this.frames[this.depth - 1]!;
              // Emit the first item immediately before attempting a batch.
              if (frame.array && frame.matches && frame.index > 0) {
                canBatch = false;
                const end = this.batch(text, i, frame, short);
                if (end > i) {
                  i = end;
                  this.expect = Expect.Delimiter;
                  break;
                }
              }
            }
            if (this.depth && c !== '{' && c !== '[') {
              const frame = this.frames[this.depth - 1]!;
              if (frame.array && !frame.matches) {
                PRIMITIVE_ITEMS.lastIndex = i;
                if (PRIMITIVE_ITEMS.test(text)) {
                  i = PRIMITIVE_ITEMS.lastIndex;
                  this.expect = Expect.Value; // A comma requires another value.
                  continue;
                }
              }
            }
            this.begin(c, i++);
          }
          break;
        case Expect.End:
          throw new SyntaxError('Unexpected trailing data');
      }
    }
    if (this.start >= 0 && this.checkLength(text.length)) {
      const part = text.slice(this.start);
      this.buffered += part.length;
      // Most spans cross only a few windows. Avoid allocating and joining
      // an array for those, but bound the chain of concatenated strings.
      if (++this.pieces <= 32) this.prefix += part;
      else {
        if (!this.fragments) {
          this.fragments = [this.prefix];
          this.prefix = '';
        }
        this.fragments.push(part);
        // Compact blocks independently so tiny chunks stay linear.
        if (this.fragments.length === 1024) {
          this.prefix += this.fragments.join('');
          this.fragments.length = 0;
        }
      }
      this.start = 0;
    }
  }

  private guessBatchEnd(text: string, start: number): number {
    // Use a likely separator (indentation and optionally the first key) as
    // a hint only. The synthetic array must parse from a known value start to
    // a real comma. A guess inside a string or nested object fails atomically.
    let before = start;
    while (before > 0 && start - before < 32 && text.charCodeAt(before - 1) <= 32) before--;
    const c = text[start];
    let after = start;
    if (c === '[') {
      // In arrays of arrays, ",[[" can mark the next row while ",["
      // often starts a child. Keep the hint short even on deep input.
      while (after - start < 8 && text[after] === '[') after++;
    } else if (c === '{' || c === '"') after++;
    if (c === '{' && text[after] === '"') {
      const colon = text.indexOf(':', after);
      if (colon !== -1 && colon - after <= 24) after = colon + 1;
    }
    const sep = ',' + text.slice(before, after);
    this.separator = sep;
    return text.lastIndexOf(sep);
  }

  private batch(text: string, start: number, frame: Frame, short: boolean): number {
    if (text.length - start > this.maxChars) return start;
    const end = short ? primitiveBatchEnd(text, start) : this.guessBatchEnd(text, start);
    if (end - start < (short ? 32 : 256)) return start;
    const key = this.projection?.key;
    const raw = text.slice(start, end);
    if (key !== undefined && raw.includes('\\u')) return start;
    const values = parseBatch(raw);
    if (!values) return start;
    if (this.projection && !hasUnambiguousKeys(raw, values, this.projection.key, this.projection.pattern)) {
      // An isolated duplicate needn't disable batching for the whole document.
      // Back off when a common key (e.g. id) keeps appearing at several depths.
      this.retryDelay = Math.min(128, 4 * this.retryDelay + 1);
      this.skipWindows = this.retryDelay;
      return start;
    }
    this.retryDelay = 0;
    this.deliverBatch(values, frame);
    return end;
  }

  private deliverBatch(values: JsonValue[], frame: Frame): void {
    const key = this.projection?.key;
    const listener = this.listener;
    if (this.fields) {
      // A pick represents the finished object, so JSON.parse's last-key-wins
      // behavior is correct even for duplicate and escaped property names.
      let count = 0;
      for (const row of values) {
        const index = frame.index++;
        if (!isObject(row)) continue;
        const result = this.fields.project(row);
        if (listener.paths) listener.emit(result, frame.path ? frame.path + '.' + index : String(index));
        else if (listener.emitBatch) values[count++] = result;
        else listener.emit(result);
      }
      if (count && !listener.paths && listener.emitBatch) {
        values.length = count;
        listener.emitBatch(values);
      }
      return;
    }
    if (!listener.paths) {
      frame.index += values.length;
      if (key === undefined) {
        if (listener.emitBatch) listener.emitBatch(values);
        else for (const row of values) listener.emit(row);
      } else {
        for (const row of values) if (hasKey(row, key)) listener.emit(row[key]!);
      }
    } else {
      for (const row of values) {
        const index = frame.index++;
        const path = frame.path ? frame.path + '.' + index : String(index);
        if (key === undefined) listener.emit(row, path);
        else if (hasKey(row, key)) listener.emit(row[key]!, path + '.' + key);
      }
    }
  }

  private begin(c: string, i: number): void {
    const parent = this.frames[this.depth - 1];
    const matches = !parent || parent.matches;
    let path = '';
    if (matches && parent) {
      if (this.listener.paths && !this.picked) {
        const key = typeof parent.key === 'string' ? parent.key : String(parent.index);
        path = parent.path ? parent.path + '.' + key : key;
      }
      // The batch scanner also uses the index to recognize the first element.
      if (parent.array) parent.index++;
    }
    if (matches && this.depth === this.selector.length) {
      this.start = i;
      this.path = path;
      if (c === '"') {
        this.token = Token.SelectedString;
        return;
      }
      if (c === '{' || c === '[') {
        this.open = 1;
        return;
      }
    }
    if (c === '{' || c === '[') {
      // Reuse one frame per depth outside the selected subtree.
      const segment = matches ? this.selector[this.depth] : undefined;
      const frame = (this.frames[this.depth] ??= { array: false, index: 0, matches: false, key: undefined, path: '' });
      frame.array = c === '[';
      frame.index = 0;
      frame.matches = frame.array && segment === EACH;
      frame.key = !frame.array && segment !== EACH ? segment : undefined;
      if (frame.key instanceof PickFields) this.picked = Object.create(null);
      frame.path = path;
      this.depth++;
      this.expect = frame.array ? Expect.FirstElement : Expect.FirstKey;
    } else if (c === '"') {
      this.isKey = false;
      this.token = Token.String;
    } else if (c === 'n' || c === 't' || c === 'f') {
      this.keyword = c === 'n' ? 'null' : c === 't' ? 'true' : 'false';
      this.remaining = this.keyword.length - 1;
      this.token = Token.Keyword;
    } else if (c === '-') this.token = Token.Minus;
    else if (c === '0') this.token = Token.Zero;
    else if (c >= '1' && c <= '9') this.token = Token.Integer;
    else throw new SyntaxError('Expected value');
  }

  private checkLength(end: number): boolean {
    const length = this.buffered + end - this.start;
    const key = this.isKey ? this.frames[this.depth - 1]!.key : undefined;
    if (key !== undefined) {
      // Each UTF-16 code unit costs at most six characters as a Unicode escape.
      const max = typeof key === 'string' ? key.length : key.maxLength;
      if (length > max * 6 + 2) {
        this.resetSpan();
        return false;
      }
    } else if (length > this.maxChars) throw new RangeError('Selected JSON exceeds maxChars');
    return true;
  }

  private take(text: string, end: number): string {
    const tail = text.slice(this.start, end);
    let raw = tail;
    if (this.fragments) {
      this.fragments.push(tail);
      raw = this.prefix + this.fragments.join('');
    } else if (this.buffered) raw = this.prefix + tail;
    this.resetSpan();
    return raw;
  }

  private resetSpan(): void {
    this.start = -1;
    if (!this.buffered) return;
    this.prefix = '';
    this.pieces = 0;
    this.fragments = undefined;
    this.buffered = 0;
  }

  private endKey(text: string, end: number): number {
    const frame = this.frames[this.depth - 1]!;
    frame.matches = false;
    if (typeof frame.key === 'string' && this.start >= 0 && !this.buffered && !this.escaped) {
      // Compare the common, unescaped spelling without allocating a key.
      const first = this.start + 1;
      frame.matches = end - first - 1 === frame.key.length && text.startsWith(frame.key, first);
      this.start = -1;
    } else if (frame.key !== undefined && this.start >= 0 && this.checkLength(end)) {
      const key = this.take(text, end);
      const name: string = this.escaped ? JSON.parse(key) : key.slice(1, -1);
      if (typeof frame.key === 'string') frame.matches = name === frame.key;
      else if (frame.key.has(name)) {
        frame.matches = true;
        this.field = name;
      }
    }
    this.isKey = false;
    if (text[end] !== ':') {
      this.expect = Expect.Colon;
      return end;
    }
    // Consume the usual compact and pretty-printed separators here.
    this.expect = Expect.Value;
    return text[end + 1] === ' ' ? end + 2 : end + 1;
  }

  private complete(text: string, end: number): void {
    const token = this.token;
    this.token = Token.None;
    this.expect = this.depth === 0 ? Expect.End : Expect.Delimiter;
    if (this.start >= 0) {
      this.checkLength(end);
      let value: JsonValue;
      if (token === Token.Keyword) {
        value = this.keyword === 'null' ? null : this.keyword === 'true';
        this.resetSpan();
      } else {
        const raw = this.take(text, end);
        // endNumber has already checked the full JSON number grammar.
        value = token >= Token.Minus ? Number(raw) : JSON.parse(raw);
      }
      if (this.picked) {
        this.picked[this.field] = value;
        this.field = '';
      } else if (this.listener.paths) this.listener.emit(value, this.path);
      else this.listener.emit(value);
    } else if (this.picked && this.depth === this.selector.length - 1) {
      const result = this.fields!.project(this.picked);
      this.picked = undefined;
      if (this.listener.paths) this.listener.emit(result, this.frames[this.depth]!.path);
      else this.listener.emit(result);
    }
  }

  private numberChar(c: string): boolean {
    const t = this.token;
    if (c >= '0' && c <= '9') {
      if (t === Token.Zero) throw new SyntaxError('Leading zero');
      if (t === Token.Minus) this.token = c === '0' ? Token.Zero : Token.Integer;
      else if (t === Token.Dot) this.token = Token.Fraction;
      else if (t === Token.ExponentStart || t === Token.ExponentSign) this.token = Token.Exponent;
    } else if (c === '.' && (t === Token.Zero || t === Token.Integer)) this.token = Token.Dot;
    else if ((c === 'E' || c === 'e') && (t === Token.Zero || t === Token.Integer || t === Token.Fraction))
      this.token = Token.ExponentStart;
    else if ((c === '+' || c === '-') && t === Token.ExponentStart) this.token = Token.ExponentSign;
    else return false;
    return true;
  }

  private endNumber(text: string, end: number): void {
    const t = this.token;
    if (t !== Token.Zero && t !== Token.Integer && t !== Token.Fraction && t !== Token.Exponent)
      throw new SyntaxError('Incomplete number');
    this.complete(text, end);
  }
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

// Avoid costly failed guesses on short windows. Without quotes or brackets,
// every comma separates items. Otherwise find a complete run of primitives.
function primitiveBatchEnd(text: string, start: number): number {
  if (text.length - start < 32 || text[start] === '{' || text[start] === '[') return -1;
  if (!/["{}[\]]/.test(text)) return text.lastIndexOf(',');
  PRIMITIVE_ITEMS.lastIndex = start;
  if (!PRIMITIVE_ITEMS.test(text)) return -1;
  return text.lastIndexOf(',', PRIMITIVE_ITEMS.lastIndex - 1);
}

// Only catch boundary guesses. A listener's SyntaxError must propagate
// without replaying any values.
function parseBatch(raw: string): JsonValue[] | undefined {
  try {
    return JSON.parse('[' + raw + ']');
  } catch (e) {
    if (e instanceof SyntaxError) return undefined;
    throw e;
  }
}

function isObject(value: JsonValue): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasKey(value: JsonValue, key: string): value is JsonObject {
  return isObject(value) && Object.hasOwn(value, key);
}

// JSON.parse collapses duplicate object keys. With escaped spellings ruled
// out, each directly matched property accounts for one key and colon.
// Any extra occurrence (including a nested key) sends us back to scanning
// before a single result is emitted. The failed test resets lastIndex.
function hasUnambiguousKeys(raw: string, values: JsonValue[], key: string, pattern: RegExp): boolean {
  let count = 0;
  while (pattern.test(raw)) count++;
  for (const row of values) if (hasKey(row, key)) count--;
  return count === 0;
}
