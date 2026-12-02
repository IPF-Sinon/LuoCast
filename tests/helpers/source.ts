/**
 * Read a source file for a structural assertion.
 *
 * Tests that assert on source text — "this selector exists", "this call is absent" —
 * are checking the file's content, not its bytes. Those are not the same thing once
 * a repository is checked out on Windows: git writes CRLF, so a selector written
 * across two lines becomes ".tool-btn,\r\n.tool-end" and indexOf never matches.
 *
 * That failure has now reached CI twice — playback-bar (v1.7.0) and inline-reader-fab
 * (v1.10.0) — both times green locally and red on the Windows runner. Fixing it in the
 * one test that broke each time left every other source-reading test carrying the same
 * latent bug. This module is the fix at the level the bug actually lives at.
 *
 * Every test that reads a file to assert on its text should go through here.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/** Repository root, two levels above tests/unit. */
export const repoRoot = resolve(__dirname, '../..')

/**
 * Read a repository-relative file as text with line endings normalised to LF.
 *
 * Normalising is not cosmetic: it makes the assertion independent of how git
 * happened to check the file out, which is the only way a text assertion can
 * mean the same thing on every machine.
 */
export function readSource(path: string): string {
  // \r\n first, then any lone \r. Replacing only the pair leaves a stray carriage return
  // in a file that mixes endings, and a stray \r inside a selector breaks indexOf just as
  // thoroughly as the pair does — the assertion would fail on a machine that produced a
  // mixed checkout, which is a harder bug to diagnose than a clean Windows one.
  return readFileSync(resolve(repoRoot, path), 'utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

/** Strip block comments, so an assertion cannot be satisfied by commented-out code. */
export function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Read and strip comments in one step — the usual shape for a structural assertion. */
export function readCode(path: string): string {
  return stripComments(readSource(path))
}
