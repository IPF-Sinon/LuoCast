import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

const PREVIEW_BLOCKS = 2100

function findTagEnd(xml: string, start: number): number {
  let quote = ''
  for (let i = start; i < xml.length; i += 1) {
    const ch = xml[i]
    if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '>') {
      return i
    }
  }
  return -1
}

function topLevelChildren(xml: string, start: number, end: number): string[] {
  const out: string[] = []
  let depth = 0
  let childStart = -1
  let i = start
  while (i < end) {
    const lt = xml.indexOf('<', i)
    if (lt < 0 || lt >= end) break
    if (xml.startsWith('<!--', lt)) {
      const close = xml.indexOf('-->', lt + 4)
      if (close < 0) break
      i = close + 3
      continue
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const close = xml.indexOf(']]>', lt + 9)
      if (close < 0) break
      i = close + 3
      continue
    }
    if (xml[lt + 1] === '?' || xml[lt + 1] === '!') {
      const close = findTagEnd(xml, lt + 1)
      if (close < 0) break
      i = close + 1
      continue
    }
    const gt = findTagEnd(xml, lt + 1)
    if (gt < 0 || gt >= end) break
    const inner = xml.slice(lt + 1, gt)
    const closing = inner.startsWith('/')
    const selfClosing = inner.trimEnd().endsWith('/')
    if (closing) {
      if (depth > 0) depth -= 1
      if (depth === 0 && childStart >= 0) {
        out.push(xml.slice(childStart, gt + 1))
        childStart = -1
      }
    } else {
      if (depth === 0) childStart = lt
      if (!selfClosing) depth += 1
      else if (depth === 0 && childStart >= 0) {
        out.push(xml.slice(childStart, gt + 1))
        childStart = -1
      }
    }
    i = gt + 1
  }
  return out
}

/**
 * Build a small initial DOCX package from the beginning of the document body.
 *
 * The upstream parser has no streaming API, so this creates a valid prefix package
 * (all styles/relationships intact, first blocks of document.xml) that can be parsed
 * and displayed while the complete package is still being parsed in the worker.
 * Returns null for short documents where the full parse is already the first page.
 */
export function makeDocxPreview(bytes: Uint8Array, maxBlocks = PREVIEW_BLOCKS): Uint8Array | null {
  let archive: Record<string, Uint8Array>
  try {
    archive = unzipSync(bytes)
  } catch {
    return null
  }
  const document = archive['word/document.xml']
  if (!document) return null
  let xml: string
  try {
    xml = strFromU8(document)
  } catch {
    return null
  }
  const bodyOpen = /<([A-Za-z_][\w.-]*:)?body(?=[\s>])/.exec(xml)
  if (!bodyOpen) return null
  const openEnd = findTagEnd(xml, bodyOpen.index + 1)
  if (openEnd < 0) return null
  const closeTag = '</' + (bodyOpen[1] ?? '') + 'body>'
  const bodyEnd = xml.indexOf(closeTag, openEnd)
  if (bodyEnd < 0) return null
  const children = topLevelChildren(xml, openEnd + 1, bodyEnd)
  const blocks = children.filter((child) => !/^<\s*(?:[A-Za-z_][\w.-]*:)?sectPr\b/.test(child))
  if (blocks.length <= maxBlocks) return null
  const sections = children.filter((child) => /^<\s*(?:[A-Za-z_][\w.-]*:)?sectPr\b/.test(child))
  const body =
    xml.slice(0, openEnd + 1) +
    blocks.slice(0, maxBlocks).join('') +
    sections.join('') +
    xml.slice(bodyEnd)
  const next: Record<string, Uint8Array> = { ...archive, 'word/document.xml': strToU8(body) }
  try {
    return zipSync(next, { level: 1 })
  } catch {
    return null
  }
}
