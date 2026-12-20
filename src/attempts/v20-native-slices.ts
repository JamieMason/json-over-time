import type { JsonListenerV6 } from '../index.js';

/** Match every array element. Strings always denote literal object keys. */
export const EACH = Symbol('each');
export type Selector = readonly (string | typeof EACH)[];

const WINDOW = 64 * 1024;
const QUOTE = 0x22;
const BACKSLASH = 0x5c;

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
  Keyword,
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
  key: string | undefined; // Only set on objects along the requested path.
  path: string;
}

/**
 * Experimental single-path projection. Only the selected values are emitted,
 * with JSON.parse semantics. Skipped containers never acquire a JS value.
 * maxChars bounds one match's JSON source in UTF-16 code units.
 */
export function selectJson(selector: Selector, emit: JsonListenerV6, maxChars = 1024 * 1024) {
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) throw new RangeError('Invalid maxChars');
  return new SliceParser([...selector], emit, maxChars);
}

class SliceParser {
  private readonly decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  private readonly frames: Frame[] = [];
  private depth = 0;
  private expect = Expect.Value;
  private token = Token.None;
  private remaining = 0;
  private keyword = '';
  private open = 0;
  private isKey = false;
  private escaped = false;

  // At most one span is live: a candidate key or a selected value. A span
  // crossing a window boundary owns only the text scanned so far.
  private start = -1;
  private prefix = '';
  private path = '';

  constructor(
    private readonly selector: Selector,
    private readonly emit: JsonListenerV6,
    private readonly maxChars: number,
  ) {}

  onChunk(bytes: Uint8Array): void {
    for (let i = 0; i < bytes.length; i += WINDOW) {
      const part = bytes.length <= WINDOW ? bytes : bytes.subarray(i, i + WINDOW);
      this.scan(this.decoder.decode(part, { stream: true }));
    }
  }

  onDone(): void {
    this.scan(this.decoder.decode());
    if (this.token >= Token.Minus) this.endNumber('', 0);
    if (this.open || this.token !== Token.None || this.expect !== Expect.End) throw new SyntaxError('Incomplete JSON');
    this.expect = Expect.Value;
  }

  private scan(text: string): void {
    let i = 0;
    while (i < text.length) {
      const c = text[i]!;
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
          if (this.isKey) this.endKey(text, i);
          else if (this.open === 0) this.complete(text, i);
        } else if (stop === BACKSLASH) {
          this.escaped = true;
          this.token = Token.Escape;
        } else throw new SyntaxError('Unescaped control character');
        continue;
      }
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
      // For a selected container just find its end. The string scanner above
      // handles quoted delimiters and escapes. JSON.parse checks the grammar.
      if (this.open > 0) {
        i++;
        if (c === '"') this.token = Token.String;
        else if (c === '{' || c === '[') this.open++;
        else if ((c === '}' || c === ']') && --this.open === 0) this.complete(text, i);
        continue;
      }
      if (this.token === Token.Keyword) {
        if (c !== this.keyword[this.keyword.length - this.remaining]) throw new SyntaxError('Invalid literal');
        i++;
        if (--this.remaining === 0) {
          this.token = Token.None;
          this.complete(text, i);
        }
        continue;
      }
      if (this.token >= Token.Minus) {
        if (this.numberChar(c)) i++;
        else this.endNumber(text, i); // Revisit the delimiter.
        continue;
      }
      if (c === ' ' || c === '\n' || c === '\r' || c === '\t') {
        i++;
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
            this.begin(c, i++);
          }
          break;
        case Expect.End:
          throw new SyntaxError('Unexpected trailing data');
      }
    }
    if (this.start >= 0 && this.checkLength(text.length)) {
      this.prefix += text.slice(this.start);
      this.start = 0;
    }
  }

  private begin(c: string, i: number): void {
    const parent = this.frames[this.depth - 1];
    const matches = !parent || parent.matches;
    let path = '';
    if (matches && parent) {
      const key = parent.key ?? String(parent.index++);
      path = parent.path ? parent.path + '.' + key : key;
    }
    if (matches && this.depth === this.selector.length) {
      this.start = i;
      this.path = path;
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
      frame.key = !frame.array && typeof segment === 'string' ? segment : undefined;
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
    const length = this.prefix.length + end - this.start;
    const key = this.isKey ? this.frames[this.depth - 1]!.key : undefined;
    if (key !== undefined) {
      // Each UTF-16 code unit costs at most six characters as a Unicode escape.
      if (length > key.length * 6 + 2) {
        this.start = -1;
        this.prefix = '';
        return false;
      }
    } else if (length > this.maxChars) throw new RangeError('Selected JSON exceeds maxChars');
    return true;
  }

  private take(text: string, end: number): string {
    const raw = this.prefix + text.slice(this.start, end);
    this.start = -1;
    this.prefix = '';
    return raw;
  }

  private endKey(text: string, end: number): void {
    const frame = this.frames[this.depth - 1]!;
    frame.matches = false;
    if (frame.key !== undefined && this.start >= 0 && this.checkLength(end)) {
      const key = this.take(text, end);
      frame.matches = (this.escaped ? JSON.parse(key) : key.slice(1, -1)) === frame.key;
    }
    this.isKey = false;
    this.expect = Expect.Colon;
  }

  private complete(text: string, end: number): void {
    this.expect = this.depth === 0 ? Expect.End : Expect.Delimiter;
    if (this.start >= 0) {
      this.checkLength(end);
      this.emit(JSON.parse(this.take(text, end)), this.path);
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
    this.token = Token.None;
    this.complete(text, end);
  }
}
