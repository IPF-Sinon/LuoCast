import { describe, expect, it } from 'vitest'
import type { CategoryBinding, DocumentCategory } from '../../src/shared/types'

/**
 * Which documents open straight into the reading workspace.
 *
 * The rule is one line in the page, but it is the line that decides whether a reader sees
 * their document or a "start presenting" button meant for slides, so it is worth pinning
 * down. Extracted here rather than imported from the page because the page module pulls in
 * the whole renderer; the shape below is what the page computes.
 */
function shouldOpenAsReader(
  category: DocumentCategory | null,
  bindings: Record<DocumentCategory, CategoryBinding> | null,
  status: string
): boolean {
  if (!category || !bindings) return false
  if (status !== 'ready') return false
  return bindings[category].viewMode === 'single-column'
}

const bindings = (viewMode: CategoryBinding['viewMode']): Record<DocumentCategory, CategoryBinding> => ({
  ppt: { viewMode, toolbarStyle: 'fab' },
  pdf: { viewMode, toolbarStyle: 'fab' },
  docx: { viewMode, toolbarStyle: 'fab' },
  xls: { viewMode, toolbarStyle: 'fab' }
})

describe('opening a document as a reader', () => {
  it('opens a document bound to single-column straight into the reader', () => {
    expect(shouldOpenAsReader('docx', bindings('single-column'), 'ready')).toBe(true)
    expect(shouldOpenAsReader('pdf', bindings('single-column'), 'ready')).toBe(true)
    expect(shouldOpenAsReader('xls', bindings('single-column'), 'ready')).toBe(true)
  })

  it('keeps a slide-bound document on the preview stage', () => {
    // A deck is presented, so it keeps the rail, the stage and the start-show button.
    expect(shouldOpenAsReader('ppt', bindings('slide'), 'ready')).toBe(false)
  })

  it('waits for the document to finish loading', () => {
    // Switching to the reader while the deck is still converting would show an empty
    // column and then jump; the stage shows the progress instead.
    expect(shouldOpenAsReader('docx', bindings('single-column'), 'loading')).toBe(false)
    expect(shouldOpenAsReader('docx', bindings('single-column'), 'error')).toBe(false)
  })

  it('does nothing before the bindings have loaded', () => {
    // The first paint happens before settings arrive. Guessing would flash the wrong view.
    expect(shouldOpenAsReader('docx', null, 'ready')).toBe(false)
  })

  it('does nothing for the home tab, which has no category', () => {
    expect(shouldOpenAsReader(null, bindings('single-column'), 'ready')).toBe(false)
  })
})
