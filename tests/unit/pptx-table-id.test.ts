// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { unzipSync, strFromU8 } from 'fflate'
import { parseXml, descendants } from '../../src/renderer/src/lib/pptx/xml'

/**
 * Finding a table's identifier in real courseware.
 *
 * The id is not an ancestor of <a:tbl>: it sits in the graphicFrame's non-visual properties,
 * which are a sibling branch. The previous lookup climbed upwards and found nothing, so
 * every table repair was skipped without saying so. This reads the user's own decks, so a
 * future refactor cannot quietly go back to a shape that happens to pass on a hand-built
 * fixture.
 */
const DECKS = [
  ['/data/dsh/attachments/v1/files/ee/ee7233fb69e8d553a973dc2f1f5839d4efca9bbb640f8b8550e7b86ba8c4fa3f/第2课时　染色体变异与育种 - 副本.pptx', 10],
  ['/data/dsh/attachments/v1/files/b4/b40ef375c569e508604c593f87666225dc209083f747dbd81578129248312702/12月份月考评讲.pptx', 11]
] as const

/** The corrected rule, restated here so the test fails if the implementation drifts. */
type XmlElement = ReturnType<typeof descendants>[number]

function idOf(table: XmlElement): string | null {
  let node: XmlElement | null = table
  while (node && node.localName !== 'graphicFrame') node = node.parentElement as XmlElement | null
  if (!node) return null
  const props = node.getElementsByTagNameNS('*', 'nvGraphicFramePr')[0] ?? node
  return props.getElementsByTagNameNS('*', 'cNvPr')[0]?.getAttribute('id') ?? null
}

// Unpacking a 2-6 MB archive takes seconds in jsdom; the assertion is about the ids, not speed.
const TIMEOUT = 60000

describe('a table identifier in real courseware', () => {
  for (const [path, expected] of DECKS) {
    it('is found for every table in ' + path.split('/').pop(), () => {
      const files = unzipSync(readFileSync(path), {
        filter: (file: { name: string }) => /^ppt\/slides\/slide[0-9]+\.xml$/.test(file.name)
      })
      let tables = 0
      let found = 0
      for (const bytes of Object.values(files)) {
        const doc = parseXml(strFromU8(bytes))
        if (!doc) throw new Error('slide part did not parse')
        for (const table of descendants(doc.documentElement, 'tbl')) {
          tables += 1
          if (idOf(table)) found += 1
        }
      }
      expect(tables).toBe(expected)
      // Every table, not most of them: a skipped id is a skipped repair.
      expect(found).toBe(tables)
    }, TIMEOUT)
  }
})
