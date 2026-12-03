import { describe, expect, it } from 'vitest'
import {
  advanceProgress,
  normalisePath,
  nextStage,
  openProgress,
  progressMatches,
  stageOrder,
  type OpenProgress,
  type OpenStage
} from '../../src/renderer/src/lib/open-progress'

const PATH = 'C:\\decks\\lesson.pptx'

describe('open-progress contract', () => {
  it('reports a stage with no measured fraction as null, never a guess', () => {
    // The reason this module exists: a stage the app cannot measure must not be
    // dressed up as a percentage.
    const report = openProgress(PATH, 'parse')
    expect(report.measured).toBeNull()
    expect(report.stage).toBe('parse')
    expect(report.path).toBe(PATH)
  })

  it('carries the message text for each stage', () => {
    expect(openProgress(PATH, 'probe').message).toBe('正在识别格式')
    expect(openProgress(PATH, 'archive').message).toBe('正在打开文件')
    expect(openProgress(PATH, 'index').message).toBe('正在读取幻灯片结构')
    expect(openProgress(PATH, 'transfer').message).toBe('正在载入文件数据')
    expect(openProgress(PATH, 'parse').message).toBe('正在解析演示文稿')
    expect(openProgress(PATH, 'ready').message).toBe('完成')
  })

  it('keeps a real measurement when the caller has one', () => {
    const report = openProgress(PATH, 'transfer', 0.5)
    expect(report.measured).toBe(0.5)
  })

  it('clamps a measurement into 0..1 rather than passing a bad value through', () => {
    expect(openProgress(PATH, 'transfer', -3).measured).toBe(0)
    expect(openProgress(PATH, 'transfer', 9).measured).toBe(1)
  })

  it('treats a non-finite measurement as unmeasured', () => {
    expect(openProgress(PATH, 'transfer', Number.NaN).measured).toBeNull()
    expect(openProgress(PATH, 'transfer', Number.POSITIVE_INFINITY).measured).toBeNull()
  })

  it('orders stages the way the open path reaches them', () => {
    const order: OpenStage[] = ['probe', 'archive', 'index', 'transfer', 'parse', 'ready']
    for (let i = 1; i < order.length; i++) {
      expect(stageOrder(order[i])).toBeGreaterThan(stageOrder(order[i - 1]))
    }
  })

  it('walks to the next stage and stops at the end', () => {
    expect(nextStage('probe')).toBe('archive')
    expect(nextStage('parse')).toBe('ready')
    expect(nextStage('ready')).toBeNull()
  })
})

describe('correlating reports to a document', () => {
  it('matches the path the caller opened', () => {
    expect(progressMatches(openProgress(PATH, 'probe'), PATH)).toBe(true)
  })

  it('ignores separators and case, because Windows', () => {
    const report = openProgress('C:/Decks/Lesson.pptx', 'probe')
    expect(progressMatches(report, 'c:\\decks\\lesson.pptx')).toBe(true)
  })

  it('does not match a different file with a shared prefix', () => {
    const report = openProgress('C:\\decks\\lesson2.pptx', 'probe')
    expect(progressMatches(report, PATH)).toBe(false)
  })

  it('normalises both separators', () => {
    expect(normalisePath('A\\B\\c.PPTX')).toBe('a/b/c.pptx')
    expect(normalisePath('A/B/c.PPTX')).toBe('a/b/c.pptx')
  })
})

describe('advanceProgress', () => {
  const at = (stage: OpenStage, measured: number | null = null): OpenProgress => ({
    path: PATH,
    stage,
    measured,
    message: openProgress(PATH, stage).message
  })

  it('takes the first report when there is nothing to compare', () => {
    expect(advanceProgress(null, at('probe')).stage).toBe('probe')
  })

  it('moves forward when a later stage arrives', () => {
    expect(advanceProgress(at('probe'), at('index')).stage).toBe('index')
  })

  it('does not go backwards when a late event arrives out of order', () => {
    // IPC can deliver an earlier stage after a later one; the bar must not rewind.
    expect(advanceProgress(at('parse'), at('archive')).stage).toBe('parse')
  })

  it('prefers a measurement over no measurement within one stage', () => {
    const result = advanceProgress(at('transfer'), at('transfer', 0.4))
    expect(result.measured).toBe(0.4)
  })

  it('keeps the larger measurement within one stage', () => {
    expect(advanceProgress(at('transfer', 0.4), at('transfer', 0.7)).measured).toBe(0.7)
    expect(advanceProgress(at('transfer', 0.7), at('transfer', 0.4)).measured).toBe(0.7)
  })

  it('does not let an unmeasured repeat erase a real measurement', () => {
    expect(advanceProgress(at('transfer', 0.7), at('transfer')).measured).toBe(0.7)
  })

  it('switches documents when the path changes', () => {
    const other: OpenProgress = {
      path: 'C:\\decks\\other.pptx',
      stage: 'probe',
      measured: null,
      message: '正在识别格式'
    }
    expect(advanceProgress(at('ready'), other).path).toBe(other.path)
  })
})
