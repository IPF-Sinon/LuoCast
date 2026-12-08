// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { ThumbRail } from '../../src/renderer/src/components/ThumbRail'
import { RenderQueue } from '../../src/renderer/src/lib/render'
import type { TabItem } from '../../src/renderer/src/lib/tabs'

/**
 * The rail must not change its hook count between renders.
 *
 * Its scroll-following effect once sat after an early return, so the loading render used
 * one hook fewer than the ready one. React treats that as a crash and unmounts the tree —
 * which is the blank window the user saw right after a deck finished parsing.
 */
function tab(status: TabItem['status']): TabItem {
  return {
    tabId: 'tab-1',
    kind: 'document',
    title: 'deck',
    filePath: '/tmp/deck.pptx',
    deckId: 'deck',
    engineMode: 'native-pptx',
    status,
    progressRatio: 1,
    progressMessage: '',
    pageCount: 3,
    pageSizes: [{ width: 1280, height: 720 }],
    currentPage: 1,
    currentStep: 0,
    hasComplexObjects: false,
    pdfDoc: null,
    pdfUrl: null,
    ink: [],
    inkDirty: false,
    boardStrokes: [],
    error: null,
    convertMs: 0,
    cached: false,
    headOnly: false
  }
}

describe('the thumbnail rail', () => {
  it('survives going from loading to ready without a hook-order crash', async () => {
    const host = document.createElement('div')
    const root = createRoot(host)
    const queue = new RenderQueue()
    const noop = (): void => undefined

    await act(async () => {
      root.render(createElement(ThumbRail, { tab: tab('loading'), queue, onSelect: noop }))
    })
    // The transition that used to throw "Rendered more hooks than during the previous render".
    await act(async () => {
      root.render(createElement(ThumbRail, { tab: tab('ready'), queue, onSelect: noop }))
    })

    expect(host.querySelector('[data-testid="thumb-rail"]')).toBeTruthy()
  })
})
