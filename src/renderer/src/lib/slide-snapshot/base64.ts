/**
 * Base64, written out rather than borrowed.
 *
 * The snapshot travels to Rust as base64 inside JSON, and comes back to the saved HTML
 * the same way. btoa cannot take UTF-8 text (the SVG document is not latin1), and it
 * throws on the whole string at once for a multi-megabyte document, so the encoder here
 * works on bytes and is chunked. It is also the one piece of that round trip a unit test
 * can check byte for byte without a browser.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

const LOOKUP: Int16Array = (() => {
  const table = new Int16Array(128).fill(-1)
  for (let i = 0; i < ALPHABET.length; i += 1) table[ALPHABET.charCodeAt(i)] = i
  return table
})()

/** UTF-8 bytes of a string. TextEncoder when the host has one. */
export function utf8Bytes(text: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text)
  const out: number[] = []
  for (let i = 0; i < text.length; i += 1) {
    const code = text.codePointAt(i) as number
    if (code > 0xffff) i += 1
    if (code < 0x80) out.push(code)
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      )
    }
  }
  return Uint8Array.from(out)
}

/** Standard base64 with padding. */
export function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = []
  // 3 bytes per group; a string in this size range would blow the argument limit.
  const GROUP = 3 * 4096
  for (let start = 0; start < bytes.length; start += GROUP) {
    const end = Math.min(start + GROUP, bytes.length)
    let chunk = ''
    for (let i = start; i < end; i += 3) {
      const a = bytes[i]
      const b = i + 1 < end ? bytes[i + 1] : 0
      const c = i + 2 < end ? bytes[i + 2] : 0
      chunk += ALPHABET[a >> 2]
      chunk += ALPHABET[((a & 0x03) << 4) | (b >> 4)]
      chunk += i + 1 < end ? ALPHABET[((b & 0x0f) << 2) | (c >> 6)] : '='
      chunk += i + 2 < end ? ALPHABET[c & 0x3f] : '='
    }
    parts.push(chunk)
  }
  return parts.join('')
}

/**
 * Decode base64, for tests and for reading back what was encoded.
 *
 * Strict on purpose: whitespace, a stray character, or a length that is not a multiple
 * of four is an error rather than something to guess around.
 */
export function decodeBase64(text: string): Uint8Array {
  const clean = text.trim()
  if (clean.length === 0) return new Uint8Array(0)
  if (clean.length % 4 !== 0) throw new Error('base64 长度必须是 4 的倍数')
  let padding = 0
  if (clean.endsWith('==')) padding = 2
  else if (clean.endsWith('=')) padding = 1
  const out = new Uint8Array((clean.length / 4) * 3 - padding)
  let written = 0
  for (let i = 0; i < clean.length; i += 4) {
    let values = 0
    for (let j = 0; j < 4; j += 1) {
      const code = clean.charCodeAt(i + j)
      const value = code === 61 ? 0 : code < 128 ? LOOKUP[code] : -1
      if (value < 0) throw new Error('base64 含非法字符')
      values = (values << 6) | value
    }
    out[written] = (values >> 16) & 0xff
    out[written + 1] = (values >> 8) & 0xff
    out[written + 2] = values & 0xff
    written += 3
  }
  // The buffer was allocated without the padding bytes already, so the bytes written so
  // far are exactly the result.
  return out


}
