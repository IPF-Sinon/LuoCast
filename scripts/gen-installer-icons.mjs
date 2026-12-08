/**
 * Installer and uninstaller icons, built from the app's own icon.
 *
 * Windows asks for two pictures the app itself never shows: the icon in the installer's
 * title bar and shortcut, and the one on the uninstaller. Both should read as the same
 * program, so they are the shipped 512px icon with a badge in the bottom-right corner —
 * a downward arrow for "install this" and a cross for "remove this".
 *
 * Everything is done here rather than with an image library: the build has no network,
 * and a PNG decoder and an ICO container are both small enough to own. The decoder reads
 * the formats Tauri's icon pipeline writes (8-bit, non-interlaced, RGB or RGBA) and
 * refuses anything else loudly rather than producing a wrong picture.
 *
 * Run: node scripts/gen-installer-icons.mjs
 * Writes src-tauri/icons/installer.ico and src-tauri/icons/uninstaller.ico.
 */

import { deflateSync, inflateSync } from 'node:zlib'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Sizes Windows picks from, in the order the shipped icon.ico already uses. */
export const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

const BADGE_INSTALL = [22, 163, 74]
const BADGE_REMOVE = [220, 38, 38]

// ------------------------------------------------------------------ PNG

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(buffer) {
  let c = 0xffffffff
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const typeBuffer = Buffer.from(type, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0)
  return Buffer.concat([length, typeBuffer, data, crc])
}

/** Encode RGBA pixels as a PNG, one filter-0 row at a time. */
export function encodePng(width, height, rgba) {
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

/**
 * Decode the PNGs this repository ships.
 *
 * Deliberately narrow: 8 bits per channel, RGB or RGBA, no interlacing. That is what
 * src-tauri/icons/icon.png is, and a clear refusal is better than a silently wrong
 * installer picture if that ever changes.
 */
export function decodePng(buffer) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(signature)) {
    throw new Error('不是 PNG 文件')
  }
  const chunks = []
  let position = 8
  while (position + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(position)
    const type = buffer.toString('latin1', position + 4, position + 8)
    const data = buffer.subarray(position + 8, position + 8 + length)
    position += 12 + length
    chunks.push({ type, data })
    if (type === 'IEND') break
  }
  const header = chunks.find((c) => c.type === 'IHDR')
  if (!header) throw new Error('PNG 缺少 IHDR')
  const width = header.data.readUInt32BE(0)
  const height = header.data.readUInt32BE(4)
  const bitDepth = header.data[8]
  const colorType = header.data[9]
  const interlace = header.data[12]
  if (bitDepth !== 8) throw new Error('只支持 8 位 PNG，实际 ' + bitDepth)
  if (colorType !== 6 && colorType !== 2) throw new Error('只支持 RGB/RGBA PNG，实际颜色类型 ' + colorType)
  if (interlace !== 0) throw new Error('不支持隔行 PNG')

  const idat = Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data))
  const raw = inflateSync(idat)
  const bpp = colorType === 6 ? 4 : 3
  const stride = width * bpp
  if (raw.length < (stride + 1) * height) throw new Error('PNG 数据不完整')

  const out = Buffer.alloc(width * height * 4)
  let previous = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)))
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0
      const b = previous[i]
      const c = i >= bpp ? previous[i - bpp] : 0
      if (filter === 1) line[i] = (line[i] + a) & 0xff
      else if (filter === 2) line[i] = (line[i] + b) & 0xff
      else if (filter === 3) line[i] = (line[i] + ((a + b) >> 1)) & 0xff
      else if (filter === 4) line[i] = (line[i] + paeth(a, b, c)) & 0xff
      else if (filter !== 0) throw new Error('未知的 PNG 行过滤 ' + filter)
    }
    for (let x = 0; x < width; x++) {
      const src = x * bpp
      const dst = (y * width + x) * 4
      out[dst] = line[src]
      out[dst + 1] = line[src + 1]
      out[dst + 2] = line[src + 2]
      out[dst + 3] = bpp === 4 ? line[src + 3] : 255
    }
    previous = line
  }
  return { width, height, rgba: out }
}

// ------------------------------------------------------------------ pixels

function clamp(value, low, high) {
  return value < low ? low : value > high ? high : value
}

function clamp01(value) {
  return clamp(value, 0, 1)
}

/**
 * Area-average resize, done in premultiplied alpha.
 *
 * Averaging straight colour pulls the colour of transparent pixels into the edge, which
 * shows up as a dark halo around the rounded tile at 16px.
 */
export function resizeRgba(src, srcWidth, srcHeight, width, height) {
  const out = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    const top = (y * srcHeight) / height
    const bottom = ((y + 1) * srcHeight) / height
    for (let x = 0; x < width; x++) {
      const left = (x * srcWidth) / width
      const right = ((x + 1) * srcWidth) / width
      let r = 0
      let g = 0
      let b = 0
      let alpha = 0
      let weight = 0
      for (let sy = Math.floor(top); sy < Math.ceil(bottom); sy++) {
        if (sy < 0 || sy >= srcHeight) continue
        const wy = Math.min(sy + 1, bottom) - Math.max(sy, top)
        if (wy <= 0) continue
        for (let sx = Math.floor(left); sx < Math.ceil(right); sx++) {
          if (sx < 0 || sx >= srcWidth) continue
          const wx = Math.min(sx + 1, right) - Math.max(sx, left)
          if (wx <= 0) continue
          const w = wx * wy
          const i = (sy * srcWidth + sx) * 4
          const a = src[i + 3] / 255
          r += src[i] * a * w
          g += src[i + 1] * a * w
          b += src[i + 2] * a * w
          alpha += a * w
          weight += w
        }
      }
      const o = (y * width + x) * 4
      if (weight === 0 || alpha === 0) continue
      out[o] = Math.round(r / alpha)
      out[o + 1] = Math.round(g / alpha)
      out[o + 2] = Math.round(b / alpha)
      out[o + 3] = Math.round((alpha / weight) * 255)
    }
  }
  return out
}

function blendPixel(rgba, size, x, y, colour, coverage) {
  if (coverage <= 0) return
  const i = (y * size + x) * 4
  const dst = rgba[i + 3] / 255
  const src = clamp01(coverage)
  const out = src + dst * (1 - src)
  if (out <= 0) return
  rgba[i] = Math.round((colour[0] * src + rgba[i] * dst * (1 - src)) / out)
  rgba[i + 1] = Math.round((colour[1] * src + rgba[i + 1] * dst * (1 - src)) / out)
  rgba[i + 2] = Math.round((colour[2] * src + rgba[i + 2] * dst * (1 - src)) / out)
  rgba[i + 3] = Math.round(out * 255)
}

function circleCoverage(x, y, cx, cy, radius) {
  const distance = Math.hypot(x + 0.5 - cx, y + 0.5 - cy)
  return clamp01(radius + 0.5 - distance)
}

function rectCoverage(x, y, x0, y0, x1, y1) {
  const px = x + 0.5
  const py = y + 0.5
  return clamp01(Math.min(px - x0 + 0.5, x1 - px + 0.5, py - y0 + 0.5, y1 - py + 0.5))
}

function distanceToSegment(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0
  const dy = y1 - y0
  const lengthSquared = dx * dx + dy * dy
  const t = lengthSquared === 0 ? 0 : clamp01(((px - x0) * dx + (py - y0) * dy) / lengthSquared)
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy))
}

/** A white cross, drawn as two round-capped bars. */
function drawCross(rgba, size, cx, cy, reach, half) {
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5
      const py = y + 0.5
      const d = Math.min(
        distanceToSegment(px, py, cx - reach, cy - reach, cx + reach, cy + reach),
        distanceToSegment(px, py, cx + reach, cy - reach, cx - reach, cy + reach)
      )
      blendPixel(rgba, size, x, y, [255, 255, 255], clamp01(half + 0.5 - d))
    }
  }
}

/** A downward arrow into a tray: the install badge. */
function drawDownload(rgba, size, cx, cy) {
  const stem = { x0: cx - 0.042 * size, x1: cx + 0.042 * size, y0: cy - 0.12 * size, y1: cy + 0.015 * size }
  const arrowTop = cy + 0.005 * size
  const arrowBottom = cy + 0.115 * size
  const halfWidth = 0.105 * size
  const tray = { x0: cx - 0.12 * size, x1: cx + 0.12 * size, y0: cy + 0.145 * size, y1: cy + 0.19 * size }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const py = y + 0.5
      let coverage = rectCoverage(x, y, stem.x0, stem.y0, stem.x1, stem.y1)
      coverage = Math.max(coverage, rectCoverage(x, y, tray.x0, tray.y0, tray.x1, tray.y1))
      if (py >= arrowTop && py <= arrowBottom) {
        const t = (py - arrowTop) / (arrowBottom - arrowTop)
        const width = halfWidth * (1 - t)
        const px = x + 0.5
        if (px >= cx - width && px <= cx + width) {
          // A triangle's slanted edge needs no anti-aliasing of its own at these sizes;
          // the rounded badge and the flat edges carry the shape.
          coverage = Math.max(coverage, Math.min(1, width * 0.6 + 0.5))
        }
      }
      blendPixel(rgba, size, x, y, [255, 255, 255], coverage)
    }
  }
}

/**
 * Composite a badge onto an icon.
 *
 * The white ring is what makes it readable on a dark taskbar and on the light installer
 * background: without it a green disc on the blue tile disappears at 16px.
 */
export function drawBadge(rgba, size, kind) {
  const cx = size * 0.762
  const cy = size * 0.762
  const radius = size * 0.216
  const colour = kind === 'uninstaller' ? BADGE_REMOVE : BADGE_INSTALL
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      blendPixel(rgba, size, x, y, [255, 255, 255], circleCoverage(x, y, cx, cy, radius * 1.22))
      blendPixel(rgba, size, x, y, colour, circleCoverage(x, y, cx, cy, radius))
    }
  }
  if (kind === 'uninstaller') drawCross(rgba, size, cx, cy, radius * 0.46, size * 0.028)
  else drawDownload(rgba, size, cx, cy)
  return rgba
}

// ------------------------------------------------------------------ ICO

/**
 * Pack PNG payloads into an ICO container.
 *
 * PNG inside ICO is what Vista and later read, and what the shipped icon.ico already
 * does at every size, so a second encoding (DIB) would be a second thing to get wrong.
 */
export function encodeIco(images) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)
  const directory = Buffer.alloc(16 * images.length)
  let offset = 6 + 16 * images.length
  images.forEach((image, index) => {
    const at = index * 16
    // 0 means 256 in this directory, which is the only size that needs the trick.
    directory[at] = image.size >= 256 ? 0 : image.size
    directory[at + 1] = image.size >= 256 ? 0 : image.size
    directory[at + 2] = 0
    directory[at + 3] = 0
    directory.writeUInt16LE(1, at + 4)
    directory.writeUInt16LE(32, at + 6)
    directory.writeUInt32LE(image.png.length, at + 8)
    directory.writeUInt32LE(offset, at + 12)
    offset += image.png.length
  })
  return Buffer.concat([header, directory, ...images.map((image) => image.png)])
}

/** Read an ICO directory back, for tests and for a repair tool. */
export function readIco(buffer) {
  if (buffer.length < 6 || buffer.readUInt16LE(2) !== 1) throw new Error('不是 ICO 文件')
  const count = buffer.readUInt16LE(4)
  const entries = []
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 16
    const size = buffer[at] === 0 ? 256 : buffer[at]
    const bytes = buffer.readUInt32LE(at + 8)
    const offset = buffer.readUInt32LE(at + 12)
    entries.push({
      size,
      bytes,
      offset,
      png: buffer.subarray(offset, offset + 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    })
  }
  return entries
}

/** Build one badge variant from the decoded base icon. */
export function buildBadgedIco(base, kind, sizes = ICO_SIZES) {
  if (base.width !== base.height || base.width < 256) {
    throw new Error('底图必须是 256px 以上的正方形')
  }
  const images = sizes.map((size) => {
    const rgba = resizeRgba(base.rgba, base.width, base.height, size, size)
    drawBadge(rgba, size, kind)
    return { size, png: encodePng(size, size, rgba) }
  })
  return encodeIco(images)
}

// ------------------------------------------------------------------ cli

export function main(root = process.cwd()) {
  const iconsDir = join(root, 'src-tauri', 'icons')
  const base = decodePng(readFileSync(join(iconsDir, 'icon.png')))
  for (const [kind, name] of [
    ['installer', 'installer.ico'],
    ['uninstaller', 'uninstaller.ico']
  ]) {
    const ico = buildBadgedIco(base, kind)
    writeFileSync(join(iconsDir, name), ico)
    console.log('[gen-installer-icons] ' + name + ' (' + ico.length + ' bytes, ' + ICO_SIZES.length + ' sizes)')
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) main()
