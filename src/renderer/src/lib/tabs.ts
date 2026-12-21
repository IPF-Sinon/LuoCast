/** Shared tab and engine types used across the renderer. */

import type { InkPage, InkStroke } from '@shared/types'
import type { PdfDocumentProxyLike } from '../lib/pdf'
import type { ReactPptxSlideTiming } from './pptx/deck'
import type { HighlightScanner } from './pptx/highlight-scan'
import type { ParsedPresentation } from '@extend-ai/react-pptx'

/**
 * Which renderer backs a tab.
 *
 * - native-pptx: parsed and drawn in the renderer, no conversion, animations work
 * - pdf:         a PDF opened directly, streamed with no copy
 * - libreoffice: converted to PDF by the bundled engine
 */
export type EngineMode = 'native-pptx' | 'pdf'

export type TabStatus = 'loading' | 'head-ready' | 'ready' | 'error'

export interface DecorationVisibility {
  /** LuoCast ink on the page, independent from the source slide's own marks. */
  ink: boolean
  /** Temporary moves authored during a presentation. */
  move: boolean
  /** Temporary scale and rotation authored during a presentation. */
  scale: boolean
}

export const DEFAULT_DECORATION_VISIBILITY: DecorationVisibility = {
  ink: true,
  move: true,
  scale: true
}

export interface TabItem {
  tabId: string
  /**
   * What this tab holds.
   *
   * A home tab has no file behind it: it is the empty state, and it is a tab rather than a
   * separate screen so that closing the last document lands somewhere the user can act,
   * and so Ctrl+T has the same meaning it does in a browser.
   */
  kind: 'document' | 'home' | 'settings' | 'about'
  filePath: string
  /** File name shown on the tab. */
  title: string
  deckId: string
  engineMode: EngineMode
  status: TabStatus
  progressRatio: number | null
  progressMessage: string
  pageCount: number
  /** Page sizes in PDF points or slide EMU converted to px, per engine. */
  pageSizes: Array<{ width: number; height: number }>
  currentPage: number
  /** Animation step within the current page. 0 means the page as authored. */
  currentStep: number
  /** Per-tab reading layout override; a new tab uses the category binding default. */
  viewMode?: 'slide' | 'single-column'
  /** True when the native parser met charts, SmartArt, equations or OLE. */
  hasComplexObjects: boolean
  pdfDoc: PdfDocumentProxyLike | null
  pdfUrl: string | null
  /**
   * The parsed presentation, when this tab uses the react-pptx engine.
   *
   * Null when the deck failed to parse; the tab then carries an error instead.
   */
  pptxParsed?: ParsedPresentation | null
  /** Per-slide animation metadata from the library's raw OOXML, for the same engine. */
  pptxTiming?: ReactPptxSlideTiming[] | null
  /** Why the react-pptx engine was abandoned, so the UI can say so. */
  pptxFallbackReason?: string | null
  /** Lazily reads run-level highlights, which the library does not parse. */
  pptxHighlights?: HighlightScanner | null
  ink: InkPage[]
  /** Per-tab presentation decorations visibility; never persisted with the document. */
  decorations: DecorationVisibility
  /**
   * True when annotations have been drawn or cleared but not yet written to disk.
   *
   * Closing a tab throws the parsed deck away, so a stroke that only exists in memory is
   * gone with it. This flag is what lets the close path ask before that happens.
   */
  inkDirty: boolean
  boardStrokes: InkStroke[]
  error: { message: string; detail?: string } | null
  convertMs: number
  cached: boolean
  /** True when only the first pages are available and a full pass is running. */
  headOnly: boolean
}

export function emptyTab(
  overrides: Partial<TabItem> & { tabId: string; filePath: string }
): TabItem {
  const name = overrides.filePath.split(/[\\/]/).pop() ?? overrides.filePath
  return {
    kind: 'document',
    title: name,
    deckId: '',
    engineMode: 'native-pptx',
    status: 'loading',
    progressRatio: 0,
    progressMessage: '',
    pageCount: 0,
    pageSizes: [],
    currentPage: 0,
    currentStep: 0,
    hasComplexObjects: false,
    pdfDoc: null,
    pdfUrl: null,
    ink: [],
    decorations: DEFAULT_DECORATION_VISIBILITY,
    inkDirty: false,
    boardStrokes: [],
    error: null,
    convertMs: 0,
    cached: false,
    headOnly: false,
    ...overrides
  }
}