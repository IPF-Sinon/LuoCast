// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import {
  forgetDocx,
  notePageCount,
  preparedDocx,
  prepareDocx,
  subscribeDocx,
  type PreparedDocx
} from '../../src/renderer/src/lib/docx/registry'

/**
 * The DOCX session, from the host's original bytes to the engine's page count.
 *
 * The engine reads the whole archive rather than individual archive parts, so the
 * host route here is deck://<id>/raw. Parsing happens once per deck and the page
 * count comes from the engine's pagination pass, not from a parser-side guess.
 *
 * The first WASM parse in jsdom takes longer than the default test timeout; the
 * shared preparation below pays for it once.
 */
const FIXTURE = join(process.cwd(), 'tests', 'fixtures', 'deck-docx.docx')
const BYTES = new Uint8Array(readFileSync(FIXTURE))
const TIMEOUT = 90000

const api = () => ({
  pptxUrl: (deckId: string, part: string) => 'http://pptx.localhost/' + deckId + '/' + part,
  deckUrl: (deckId: string) => 'http://deck.localhost/' + deckId + '/deck.pdf'
})

interface FetchState {
  calls: number
}

/** Serve the fixture through the raw route, the way the shell serves a native deck. */
function stubFetch(bytes: Uint8Array | null): { state: FetchState; restore: () => void } {
  const real = globalThis.fetch
  const state: FetchState = { calls: 0 }
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    state.calls += 1
    const url = String(input)
    if (!bytes || !url.endsWith('/raw')) {
      return { ok: false, arrayBuffer: async () => new ArrayBuffer(0) } as Response
    }
    return {
      ok: true,
      arrayBuffer: async () =>
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    } as Response
  }) as typeof fetch
  return {
    state,
    restore: () => {
      globalThis.fetch = real
    }
  }
}

let prepared: PreparedDocx
let sharedFetch: FetchState

beforeAll(async () => {
  const stub = stubFetch(BYTES)
  sharedFetch = stub.state
  try {
    forgetDocx('deck-a')
    const value = await prepareDocx('deck-a', api())
    if (!value) throw new Error('fixture did not prepare')
    prepared = value
  } finally {
    stub.restore()
  }
}, TIMEOUT)

describe('preparing a document', () => {
  it(
    'reads the original bytes and reports the engine page count',
    () => {
      expect(prepared.deckId).toBe('deck-a')
      // One authored page break, so two pages of content.
      expect(prepared.pages).toHaveLength(2)
      expect(prepared.pageSizes).toHaveLength(2)
      expect(sharedFetch.calls).toBe(1)
      expect(prepared.parsed.model.nodes.length).toBeGreaterThan(4)
    },
    TIMEOUT
  )

  it(
    'reports the authored A4 page box for every page',
    () => {
      for (const page of prepared.pageSizes) {
        expect(Math.round(page.width)).toBe(794)
        expect(Math.round(page.height)).toBe(1123)
      }
    },
    TIMEOUT
  )

  it(
    'parses once, however many components ask',
    async () => {
      const stub = stubFetch(BYTES)
      try {
        forgetDocx('deck-c')
        const [first, second] = await Promise.all([
          prepareDocx('deck-c', api()),
          prepareDocx('deck-c', api())
        ])
        expect(first).toBe(second)
        const afterFirst = stub.state.calls
        // A third caller gets the memoised result without touching the archive.
        await prepareDocx('deck-c', api())
        expect(stub.state.calls).toBe(afterFirst)
        expect(preparedDocx('deck-c')).not.toBeNull()
      } finally {
        stub.restore()
      }
    },
    TIMEOUT
  )

  it(
    'returns null for a deck with no original bytes',
    async () => {
      const stub = stubFetch(null)
      try {
        forgetDocx('deck-d')
        const value = await prepareDocx('deck-d', api())
        // Nothing to draw: the caller converts instead of showing a blank stage.
        expect(value).toBeNull()
      } finally {
        stub.restore()
      }
    },
    TIMEOUT
  )
})

describe('the live viewer correcting the page count', () => {
  it(
    'replaces the estimate and tells every mounted view',
    () => {
      let notified = 0
      const off = subscribeDocx('deck-a', () => {
        notified += 1
      })

      notePageCount('deck-a', 3)
      expect(preparedDocx('deck-a')!.pages).toHaveLength(3)
      expect(preparedDocx('deck-a')!.pageSizes).toHaveLength(3)
      expect(notified).toBe(1)

      // The same count is not a change, so it must not trigger a render storm.
      notePageCount('deck-a', 3)
      expect(notified).toBe(1)
      off()
    },
    TIMEOUT
  )
})
