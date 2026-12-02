import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readSource, stripComments, readCode } from '../helpers/source'

/**
 * The helper itself.
 *
 * This exists because the same fault reached CI twice — playback-bar in v1.7.0 and
 * inline-reader-fab in v1.10.0 — both times because a test read source with a bare
 * readFileSync and asserted on a selector written across two lines. On a Windows checkout
 * git writes CRLF, so the text being searched is ".tool-btn,\r\n.tool-end" and indexOf
 * never finds the LF-only string. Green locally, red on the runner.
 *
 * Fixing it in whichever test broke each time left every other source-reading test carrying
 * the same latent bug. The fix belongs in one place, and that place needs a test of its own:
 * if someone "simplifies" readSource back to a bare readFileSync, this is what catches it
 * before the Windows runner does.
 */
/** A file written with CRLF, standing in for a Windows checkout. */
function withCrlfFile(contents: string, run: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'readsource-'))
  try {
    writeFileSync(join(dir, 'sample.css'), contents, 'utf8')
    run(join(dir, 'sample.css'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('readSource', () => {
  it('normalises CRLF to LF', () => {
    // The assertion that matters: a two-line selector has to be findable by its LF form.
    withCrlfFile('.tool-btn,\r\n.tool-end {\r\n  color: red;\r\n}\r\n', (path) => {
      const text = readSource(path)
      expect(text).not.toContain('\r')
      expect(text).toContain('.tool-btn,\n.tool-end')
    })
  })

  it('leaves an already-LF file alone', () => {
    withCrlfFile('.a {\n  color: red;\n}\n', (path) => {
      expect(readSource(path)).toBe('.a {\n  color: red;\n}\n')
    })
  })

  it('normalises a lone CR as well', () => {
    // Old Mac line endings are rare, but a mixed file is not impossible and the cost of
    // handling it is one character in a regular expression.
    withCrlfFile('a\rb\r\n', (path) => {
      expect(readSource(path)).not.toContain('\r')
    })
  })

  it('reads a repository-relative path', () => {
    // The other half of the contract: callers pass "src/..." and never build a path.
    expect(readSource('package.json')).toContain('"name"')
  })
})

describe('stripComments', () => {
  it('removes block comments', () => {
    expect(stripComments('a /* hidden */ b')).toBe('a  b')
  })

  it('removes a multi-line block comment', () => {
    expect(stripComments('.x {\n  /* one\n     two */\n  color: red;\n}')).toContain('color: red')
  })

  it('does not remove line comments', () => {
    // Deliberate: a line comment inside a string literal is not a comment, and stripping
    // // everywhere would corrupt URLs and regexes. Tests that need line comments stripped
    // do it themselves, on top of this.
    expect(stripComments('a // b')).toBe('a // b')
  })

  it('leaves code that contains no comment untouched', () => {
    expect(stripComments('.a { color: red; }')).toBe('.a { color: red; }')
  })
})

describe('readCode', () => {
  it('is readSource and stripComments together', () => {
    withCrlfFile('.a,\r\n.b {\r\n  /* why */\r\n  color: red;\r\n}\r\n', (path) => {
      const code = readCode(path)
      expect(code).toContain('.a,\n.b')
      expect(code).not.toContain('why')
    })
  })
})
