/** Shared tab and engine types used across the renderer. */

import type { InkPage, InkStroke } from '@shared/types'
import type { PdfDocumentProxyLike } from '../lib/pdf'
import type { LoadedNativeDeck, ReactPptxSlideTiming } from './pptx/deck'
import type { HighlightScanner } from './pptx/highlight-scan'
import type { ParsedPresentation } from '@extend-ai/react-pptx'

/**
 * Which renderer backs a tab.
 *
 * - native-pptx: parsed and drawn in the renderer, no conversion, animations work
 * - pdf:         a PDF opened directly, streamed with no copy
 * - libreoffice: converted to PDF by the bundled engine
 */
export type EngineMode = 'native-pptx' | 'pdf' | 'libreoffice'

export type TabStatus = 'loading' | 'head-ready' | 'ready' | 'error'

export interface TabItem {
  tabId: string
  /**
   * What this tab holds.
   *
   * A home tab has no file behind it: it is the empty state, and it is a tab rather than a
   * separate screen so that closing the last document lands somewhere the user can act,
   * and so Ctrl+T has the same meaning it does in a browser.
   */
  kind: 'document' | 'home'
  filePath: string
  /** File name shown on the tab. */
  title: string
  deckId: string
  engineMode: EngineMode
  status: TabStatus
  progressRatio: number
  progressMessage: string
  pageCount: number
  /** Page sizes in PDF points or slide EMU converted to px, per engine. */
  pageSizes: Array<{ width: number; height: number }>
  currentPage: number
  /** Animation step within the current page. 0 means the page as authored. */
  currentStep: number
  /** True when the native parser met charts, SmartArt, equations or OLE. */
  hasComplexObjects: boolean
  pdfDoc: PdfDocumentProxyLike | null
  pdfUrl: string | null
  nativeDeck: LoadedNativeDeck | null
  /**
   * Which engine this tab was opened with, decided once at open time.
   *
   * Stored per tab rather than read live from settings: the deck is already parsed by the
   * time the user changes the setting, and swapping engines mid-session would mean
   * re-parsing and losing the current page. Changing the setting affects the next open.
   */
  pptxEngine?: 'native' | 'react-pptx'
  /**
   * The parsed presentation, when this tab uses the react-pptx engine.
   *
   * Null for the native engine, and also when react-pptx failed and the tab fell back —
   * in that case pptxEngine is 'native' and this is null.
   */
  pptxParsed?: ParsedPresentation | null
  /** Per-slide animation metadata from the library's raw OOXML, for the same engine. */
  pptxTiming?: ReactPptxSlideTiming[] | null
  /** Why the react-pptx engine was abandoned, so the UI can say so. */
  pptxFallbackReason?: string | null
  /** Lazily reads run-level highlights, which the library does not parse. */
  pptxHighlights?: HighlightScanner | null
  ink: InkPage[]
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
    engineMode: 'libreoffice',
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
    nativeDeck: null,
    ink: [],
    inkDirty: false,
    boardStrokes: [],
    error: null,
    convertMs: 0,
    cached: false,
    headOnly: false,
    ...overrides
  }
}