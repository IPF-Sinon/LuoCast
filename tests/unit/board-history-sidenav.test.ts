import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  canUndo,
  commitHistory,
  fromSnapshot,
  initHistory,
  undoHistory
} from '../../src/renderer/src/lib/ink-history'
import { parsePageJump, pageProgress } from '../../src/renderer/src/components/SideNav'

/**
 * Two faults about state that exists but is not kept: a whiteboard whose undo was a stroke
 * count rather than a history, and a jump field whose "which side" was a single boolean
 * shared by both edges.
 *
 * The history behaviour is checked against the real ink-history functions, the way the board
 * uses them. The wiring — that the board routes through that stack and that the keyboard
 * gives up on a focused field — is checked by reading the source, because neither is
 * observable without a browser.
 */
const root = resolve(__dirname, '../..')
const playback = readFileSync(resolve(root, 'src/renderer/src/pages/Playback.tsx'), 'utf8')
const sideNav = readFileSync(resolve(root, 'src/renderer/src/components/SideNav.tsx'), 'utf8')

interface Stroke {
  page: number
  id: string
}

const stroke = (id: string): Stroke => ({ page: 0, id })

describe('a cleared whiteboard sheet can be brought back', () => {
  it('records a clear as an entry, so one undo restores everything', () => {
    // The whole fix: a clear used to set the length to zero and that was the end of it.
    const withStrokes = initHistory<Stroke>([stroke('a'), stroke('b')])
    const cleared = commitHistory(withStrokes, [])
    expect(canUndo(cleared)).toBe(true)
    const restored = undoHistory(cleared)
    expect(fromSnapshot<Stroke>(restored.present).map((s) => s.id)).toEqual(['a', 'b'])
  })

  it('still allows undo after several clears and strokes', () => {
    let entry = initHistory<Stroke>([])
    entry = commitHistory(entry, [stroke('a')])
    entry = commitHistory(entry, [])
    entry = commitHistory(entry, [stroke('b')])
    expect(fromSnapshot<Stroke>(entry.present).map((s) => s.id)).toEqual(['b'])
    entry = undoHistory(entry)
    expect(fromSnapshot<Stroke>(entry.present)).toEqual([])
    entry = undoHistory(entry)
    expect(fromSnapshot<Stroke>(entry.present).map((s) => s.id)).toEqual(['a'])
  })

  it('is not the stroke count it used to be', () => {
    // A count of zero is indistinguishable from "nothing has happened", which is why the
    // button greyed out on a clear and the strokes were gone.
    const cleared = commitHistory(initHistory<Stroke>([stroke('a')]), [])
    expect(cleared.present).toHaveLength(0)
    expect(canUndo(cleared)).toBe(true)
  })
})

describe('board sheets keep separate histories', () => {
  it('clearing one sheet leaves the other untouched', () => {
    // Keyed by sheet index, exactly as the slide stacks are keyed by page. Two sheets, one
    // stack each: clearing the first must not touch the second.
    const stacks: Record<number, ReturnType<typeof initHistory<Stroke>>> = {
      0: initHistory<Stroke>([stroke('a')]),
      1: initHistory<Stroke>([stroke('b')])
    }
    stacks[0] = commitHistory(stacks[0], [])

    expect(fromSnapshot<Stroke>(stacks[0].present)).toEqual([])
    expect(fromSnapshot<Stroke>(stacks[1].present).map((s) => s.id)).toEqual(['b'])
    expect(canUndo(stacks[1])).toBe(false)
  })

  it('undo on one sheet does not step the other back', () => {
    const stacks: Record<number, ReturnType<typeof initHistory<Stroke>>> = {
      0: initHistory<Stroke>([stroke('a')]),
      1: initHistory<Stroke>([stroke('b')])
    }
    stacks[0] = commitHistory(stacks[0], [])
    stacks[0] = undoHistory(stacks[0])
    expect(fromSnapshot<Stroke>(stacks[0].present).map((s) => s.id)).toEqual(['a'])
    expect(fromSnapshot<Stroke>(stacks[1].present).map((s) => s.id)).toEqual(['b'])
  })
})

describe('the board is wired to that history', () => {
  it('has a stack of its own, keyed by sheet', () => {
    expect(playback).toMatch(/boardHistoryRef = useRef<Record<number, HistoryEntry>>\(\{\}\)/)
  })

  it('routes every board edit through the stack', () => {
    expect(playback).toMatch(/commitBoardStroke/)
    expect(playback).toMatch(/undoBoardStroke/)
    expect(playback).toMatch(/clearBoard/)
    // The three that replaced the old direct mutations.
    expect(playback).not.toMatch(/setBoardStrokes\(boardStrokes\.slice\(0, -1\)\)/)
  })

  it('asks the stack whether undo is possible, not the stroke count', () => {
    // The root cause in one line: length > 0 is not a history.
    expect(playback).not.toMatch(/boardStrokes\.length > 0/)
    expect(playback).toMatch(/boardOpen \? canUndo\(boardEntry\(\)\)/)
  })

  it('sends the keyboard to the board while the board is open', () => {
    // Reaching through to the slide would restore a stroke nobody can see.
    const undoBlock = playback.slice(playback.indexOf("case 'z':"), playback.indexOf("case 'z':") + 600)
    expect(undoBlock).toMatch(/state\.boardOpen/)
    expect(undoBlock).toMatch(/state\.undoBoard\(\)/)
  })
})

describe('a focused text field owns the keyboard', () => {
  it('returns early when an input has focus', () => {
    // Otherwise typing a page number paged the deck on every arrow key and left the show
    // on Escape.
    const handler = playback.slice(playback.indexOf('const onKey ='), playback.indexOf('const onKey =') + 700)
    expect(handler).toMatch(/target instanceof HTMLInputElement/)
    expect(handler).toMatch(/target instanceof HTMLTextAreaElement/)
    expect(handler).toMatch(/return/)
  })

  it('does so before any key is acted on', () => {
    // The guard has to come before the switch, or the first key has already been handled.
    const handler = playback.slice(playback.indexOf('const onKey ='), playback.indexOf('const onKey =') + 700)
    const guardAt = handler.indexOf('HTMLInputElement')
    const switchAt = handler.indexOf('switch (key)')
    expect(guardAt).toBeGreaterThan(-1)
    expect(switchAt).toBeGreaterThan(guardAt)
  })
})

describe('the jump field belongs to one side', () => {
  it('records which side is open, not merely that one is', () => {
    expect(sideNav).toMatch(/jumpingSide, setJumpingSide\] = useState<'left' \| 'right' \| null>\(null\)/)
    expect(sideNav).not.toMatch(/\[jumping, setJumping\]/)
  })

  it('gives each edge its own input ref', () => {
    // One shared ref was the fault: focus went to whichever mounted last, and touching the
    // other side blurred this one, which commits and closes the field.
    expect(sideNav).toMatch(/leftInputRef/)
    expect(sideNav).toMatch(/rightInputRef/)
    expect(sideNav).not.toMatch(/const inputRef = useRef/)
  })

  it('renders the field only on the side that was clicked', () => {
    expect(sideNav).toMatch(/jumpingSide === side \?/)
  })

  it('stops key events inside the field from reaching the page keys', () => {
    expect(sideNav).toMatch(/event\.stopPropagation\(\)/)
  })
})

describe('the jump field still parses what it did', () => {
  it('reads a typed page as a zero-based index', () => {
    expect(parsePageJump('40', 62)).toBe(39)
  })

  it('clamps past the end rather than doing nothing', () => {
    expect(parsePageJump('99', 62)).toBe(61)
  })

  it('rejects what is not a page number', () => {
    expect(parsePageJump('', 62)).toBeNull()
    expect(parsePageJump('abc', 62)).toBeNull()
    expect(parsePageJump('0', 62)).toBeNull()
  })

  it('reports progress as a fraction of the deck', () => {
    expect(pageProgress(0, 10)).toBeCloseTo(0.1)
    expect(pageProgress(9, 10)).toBe(1)
  })
})
