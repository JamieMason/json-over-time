const STREAM = { stream: true };

/** Strict UTF-8 decoding for the selector. A leading U+FEFF is data. */
export class Utf8Decoder {
  private readonly native = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  private streaming = false;
  private remaining = 0;
  private point = 0;
  private low = 0x80;
  private high = 0xbf;

  decode(bytes: Uint8Array): string {
    const length = bytes.length;
    if (!length) return '';
    const endsInAscii = bytes[length - 1]! < 0x80;
    // Avoid a native call for tiny fragments. The crossover is higher for
    // multibyte input, where fewer UTF-16 units need to be appended.
    if (!this.streaming && length <= 32 && (length <= 10 || this.remaining || bytes[0]! >= 0x80 || !endsInAscii)) {
      return this.short(bytes);
    }

    // Finish a split character before handing the rest to TextDecoder.
    // At most three bytes are pending, and here this input exceeds 32 bytes
    // whenever the short decoder has an unfinished character.
    let prefix = '';
    if (this.remaining) {
      const end = this.remaining;
      prefix = this.short(bytes.subarray(0, end));
      bytes = bytes.subarray(end);
    }
    // An ASCII byte cannot be part of a multibyte character. A successful
    // non-streaming decode therefore leaves no pending bytes at this boundary.
    this.streaming = !endsInAscii;
    const text = this.streaming ? this.native.decode(bytes, STREAM) : this.native.decode(bytes);
    return prefix + text;
  }

  finish(): void {
    if (this.remaining) throw new TypeError('Incomplete UTF-8 sequence');
    if (this.streaming) this.native.decode();
    this.streaming = false;
  }

  private short(bytes: Uint8Array): string {
    let text = '';
    for (let i = 0; i < bytes.length; i++) {
      const byte = bytes[i]!;
      if (this.remaining) {
        if (byte < this.low || byte > this.high) throw new TypeError('Invalid UTF-8 continuation byte');
        this.low = 0x80;
        this.high = 0xbf;
        this.point = (this.point << 6) | (byte & 0x3f);
        if (--this.remaining === 0) text += String.fromCodePoint(this.point);
      } else if (byte < 0x80) text += String.fromCharCode(byte);
      else if (byte < 0xc2 || byte > 0xf4) throw new TypeError('Invalid UTF-8 leading byte');
      else if (byte < 0xe0) {
        this.point = byte & 0x1f;
        this.remaining = 1;
      } else if (byte < 0xf0) {
        this.point = byte & 0x0f;
        this.remaining = 2;
        // Exclude overlong forms and UTF-16 surrogates.
        if (byte === 0xe0) this.low = 0xa0;
        if (byte === 0xed) this.high = 0x9f;
      } else {
        this.point = byte & 0x07;
        this.remaining = 3;
        // Exclude overlong forms and values above U+10FFFF.
        if (byte === 0xf0) this.low = 0x90;
        if (byte === 0xf4) this.high = 0x8f;
      }
    }
    return text;
  }
}
