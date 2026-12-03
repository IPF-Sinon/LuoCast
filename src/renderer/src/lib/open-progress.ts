/**
 * Real staged progress for opening a document.
 *
 * Opening a deck used to report nothing between "start" and "ready". The Rust side
 * emitted no events at all (emit_progress in commands.rs had zero callers), and the UI
 * wrote a hardcoded 0.2 before awaiting the WASM parse. The bar therefore sat still for
 * the whole parse and read as a hang.
 *
 * This module is the contract for the fix, and it holds to one rule: every stage name
 * is work that actually completed, and no stage carries a made-up percentage.
 *
 * There are no weights here on purpose. A weighted 0..1 bar would need a guess about how
 * long each stage takes, and that guess is wrong for the first deck opened (10.3 MB of
 * WASM to instantiate) versus every one after it. Stages are reported as discrete facts;
 * the UI decides how to draw them.
 *
 * Correlation is by file path, not deck id: the id is computed on the Rust side and only
 * arrives with the open result, so at the moment the first events fire the renderer has
 * no id to filter on.
 */

/**
 * A stage of opening one document, in the order the open path reaches it.
 *
 * Each entry is a point where work really completes and a caller can honestly say what
 * is happening. Nothing here is inferred or interpolated.
 */
export type OpenStage =
  // Rust: detect() classified the file by content.
  | 'probe'
  // Rust: ZipVfs::open indexed the central directory.
  | 'archive'
  // Rust: presentation.xml and its rels were resolved into a slide list.
  | 'index'
  // Renderer: the whole archive arrived from deck://<id>/raw.
  | 'transfer'
  // Renderer: the WASM parser returned a document.
  | 'parse'
  // Renderer: everything the open path needs is in place.
  | 'ready'

/**
 * One progress report.
 *
 * `path` is the correlation key. There is deliberately no ratio: a stage either happened
 * or it has not, and inventing a number between two stages would be a fabricated
 * percentage. A caller that can measure a real fraction (the transfer, once a
 * Content-Length is known) reports it through `measured`.
 */
export interface OpenProgress {
  /** The document being opened, as the caller knows it: the path it passed in. */
  path: string
  /** What just finished. */
  stage: OpenStage
  /**
   * A real measured fraction of this stage in 0..1, when one exists.
   *
   * Null for every stage the app cannot observe incrementally, which is all of them but
   * the transfer. Null is the honest answer, not a placeholder to be filled in later.
   */
  measured: number | null
  /** Human-readable text for the UI. Chinese, like the rest of the copy. */
  message: string
}

/** User-facing text per stage. Mirrors src/shared/strings.zh.ts phrasing. */
const STAGE_MESSAGE: Record<OpenStage, string> = {
  probe: '正在识别格式',
  archive: '正在打开文件',
  index: '正在读取幻灯片结构',
  transfer: '正在载入文件数据',
  parse: '正在解析演示文稿',
  ready: '完成'
}

/** The stages in the order the open path reaches them. */
const STAGE_ORDER: readonly OpenStage[] = [
  'probe',
  'archive',
  'index',
  'transfer',
  'parse',
  'ready'
]

/** Position of a stage in the open path, for ordering two reports. */
export function stageOrder(stage: OpenStage): number {
  const at = STAGE_ORDER.indexOf(stage)
  return at < 0 ? 0 : at
}

/** The stage after this one, or null at the end of the path. */
export function nextStage(stage: OpenStage): OpenStage | null {
  const at = stageOrder(stage)
  return STAGE_ORDER[at + 1] ?? null
}

/**
 * Build one report.
 *
 * `measured` is passed only when the caller genuinely knows a fraction; anything else
 * leaves it null. The single place a measurement is clamped, so a bad value cannot
 * escape 0..1.
 */
export function openProgress(
  path: string,
  stage: OpenStage,
  measured?: number | null
): OpenProgress {
  const known =
    measured !== undefined && measured !== null && Number.isFinite(measured)
      ? clamp01(measured)
      : null
  return { path, stage, measured: known, message: STAGE_MESSAGE[stage] }
}

function clamp01(value: number): number {
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

/**
 * Normalise a path for comparison.
 *
 * Windows paths arrive with either separator and any case; the same file must match
 * whichever form the shell and the caller each happened to use.
 */
export function normalisePath(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase()
}

/** Whether a report belongs to the document at `path`. */
export function progressMatches(report: { path: string }, path: string): boolean {
  return normalisePath(report.path) === normalisePath(path)
}

/**
 * Keep the furthest report for one document.
 *
 * Events can arrive out of order across IPC, and a late "archive" must not drag the UI
 * backwards after "parse". Stages are ordered, so the later stage wins; within one stage
 * a larger real measurement wins, and a measurement beats no measurement.
 */
export function advanceProgress(
  current: OpenProgress | null,
  next: OpenProgress
): OpenProgress {
  if (!current) return next
  if (normalisePath(current.path) !== normalisePath(next.path)) return next
  const order = stageOrder(next.stage) - stageOrder(current.stage)
  if (order > 0) return next
  if (order < 0) return current
  if (current.measured === null && next.measured !== null) return next
  if (current.measured !== null && next.measured === null) return current
  if (current.measured !== null && next.measured !== null && next.measured > current.measured) {
    return next
  }
  return current
}
