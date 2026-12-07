# LuoCast (洛映)


![Theme colour](https://img.shields.io/badge/theme%20colour-Tianyi%20Azure-66CCFF)

[简体中文](README.md) | [English](README.en.md)

An open-source classroom presentation player. PPTX, Word, Excel, CSV and PDF all open
**natively** — no Office install, no network access.

A Windows desktop app built on Tauri 2 and WebView2. One NSIS installer of about 12.6 MB,
with no bundled conversion engine and nothing to download on first use.

## Features

### Native rendering, chosen by file content

| Format | Parser | Notes |
| --- | --- | --- |
| `.pptx` `.pptm` `.ppsx` `.ppsm` `.potx` | react-pptx (WASM) | Parses the package directly; no extraction, no conversion |
| `.ppt` `.pps` `.pot` | react-pptx (WASM) | The legacy binary package is handed to the parser whole |
| `.odp` `.otp` | react-pptx (WASM) | Experimental |
| `.docx` `.docm` `.dotx` | LuoCast native | Paragraph styles, lists, merged table cells, images, pagination, columns and shading |
| `.xlsx` `.xlsm` `.xltx` `.xls` `.xlt` `.xla` `.csv` `.tsv` | calamine, plus a geometry reader | Merged cells, column widths, multiple sheets, automatic GBK decoding; a legacy `.xls` keeps its merges and widths, read from the binary stream |
| `.pdf` | Native | Streaming render through pdf.js with Range requests |

The format is decided by **what the file contains**, with the extension used only as a
hint; a mismatch between the two is reported.

Presentations support click-to-advance animation, motion paths, click triggers and slide
transitions, as well as the navigation buttons decks ship with — the "back" arrow in the
corner and the numbered tabs along the bottom jump where the author pointed them.

### Reading and presenting

- **View bound to file type**: presentations open in slide mode with the standard bottom
  bar; documents, spreadsheets and PDFs open in a single-column view with a floating ball
- **Single column**: pages run continuously at full width, pinch to zoom 50%–300%, visible
  pages redraw at high resolution
- **Floating toolbar**: a 48 px frosted ball you can drag to any edge; it expands to pen,
  eraser, undo, clear, whiteboard and view switching, and collapses when you start writing
- **Annotations**: an ink layer locked to the content scale, so marks do not drift while
  scrolling or zooming; a multi-page whiteboard with margins
- **Presenting**: the preview stays mounted, so entering and leaving a show never reloads
  the document, and leaving returns you exactly where you were

### Home screen

- The character illustration changes pose as soon as a file is dragged in, with a
  breathing dashed border and a spreading glow — feedback before you let go
- Four format cards, each filtering its own file type
- Title, hint text and character image are all replaceable; or replace the whole screen
  with **your own HTML** (see below)

### Also

- **Theme colour**: Tianyi Blue `#66CCFF` by default, five presets plus a colour picker,
  with the whole UI derived from one variable
- **Preload at login**: when enabled the app waits silently in the tray, so a double click
  in class opens instantly
- **Tabs**: the home screen is a tab, `Ctrl+T` opens another, closing the last document
  returns to home
- **Open progress**: native indexing runs on a background thread and the UI reports the
  stage that actually finished ("opening the file", "reading the slide structure",
  "parsing the presentation"); stages with no measurable duration show an animated bar
  rather than an invented percentage

## Download

[Latest release](https://github.com/IPF-Sinon/LuoCast/releases/latest)

Each release carries two files, both named with the version:

- `LuoCast-vX.Y.Z-x64-Setup.exe` — NSIS installer
- `LuoCast-vX.Y.Z-x64-portable.exe` — a single file, no install

`sha256sums.txt` covers both.

## Building

CI packages on GitHub Actions' `windows-latest`.

```bash
pnpm install
pnpm typecheck    # tsc -p tsconfig.node.json && tsc -p tsconfig.web.json && tsc -p tsconfig.pptx.json
pnpm lint         # eslint . --max-warnings 0
pnpm test         # vitest run
pnpm build        # copy pdf.js / pptx assets, then vite build
```

Rust:

```bash
cd src-tauri
cargo test --all-targets
cargo clippy --all-targets
```

Packaging needs the Tauri CLI. CI installs it with
`pnpm add -D -w "@tauri-apps/cli@~2.12.0"` and then runs
`pnpm exec tauri build --bundles nsis`.

## Repository layout

```
src-tauri/            Rust shell
  src/
    lib.rs            window, tray, single instance, URI protocol registration
    commands.rs       the IPC surface
    protocol.rs       deck:// pptx:// home:// protocols and MIME types
    open_progress.rs  staged open events, keyed by file path
    zip_vfs.rs        ZIP reading (central directory, ZIP64)
    detect.rs         format detection by content
    spreadsheet.rs    calamine sheet parsing and GBK decoding
    ink.rs settings.rs paths.rs log.rs types.rs
  tauri.conf.json     app configuration and file associations

src/
  renderer/src/       React 19 renderer
    lib/pptx/         OOXML presentation parsing, animation and table correction
    lib/docx/         OOXML document parsing and pagination
    lib/sheet/        sheet model and windowed cache
    components/       HomeView DocxView SheetView SingleColumnView FloatingBallToolbar …
    pages/            Preview Playback
    platform/api.ts   the host capability seam (the renderer never touches Tauri directly)
  shared/             types and the format table shared by both sides
```

## Custom HTML home screen

Settings → Home → choose "custom HTML" and point it at any local `.html` file. The folder
that file lives in is served over the `home://` protocol, so the page can load its own CSS,
JS and images normally.

**Host → your page** (`window.addEventListener('message', ...)`):

```js
// drag state
{ source: 'luocast-host', type: 'drag-state', state: 'enter' | 'over' | 'leave' | 'drop' }
// theme colour
{ source: 'luocast-host', type: 'theme', accent: '#66CCFF' }
```

**Your page → host** (`window.parent.postMessage(...)`):

```js
{ source: 'luocast-home', type: 'pick-file', category?: 'ppt' | 'pdf' | 'docx' | 'xls' }
{ source: 'luocast-home', type: 'open-settings' }
{ source: 'luocast-home', type: 'open-about' }
```

A complete example lives in `src/renderer/src/assets/example-home.html`. If the page is
moved or deleted, the built-in home screen comes back automatically.

Scripts in a custom home page run, because that page is a file you chose yourself. Only
load pages you trust.

## Large files

The parser refuses presentations over 100 MB by default, and a classroom deck with an
embedded video passes that easily. LuoCast raises the ceiling to the file's own size: a
277 MB deck (video plus three embedded font families) opens in about thirty seconds,
because the embedded media is never decoded.

## Updates

Settings → Updates checks on demand, or at launch if you leave that on. It tells you whether a
newer release exists and where to download it. It does **not** replace the running program:
that needs a signed manifest and a replacement helper, and an updater that is wrong cannot
fix itself with a later release. That path stays off until it has been exercised on Windows
with a provisioned signing key.

An update mirror may be configured. It replaces the request address only; it does not change
which repository the answer describes.

## Known limitations

- `.xls` (BIFF8) does not read merged cells or column widths; it renders as a uniform grid
- Legacy binary `.doc` / `.dot` is not supported and asks you to save as `.docx`
- SmartArt, charts, OLE objects and EMF/WMF depend on the upstream parser and may differ
  from the original file
- Audio and video are not replayed
- Table and text-box layout follows PowerPoint's measurements; on a machine missing the
  authored font, line breaks can land differently

## Credits

PPTX rendering in LuoCast is built on two open-source projects:

- [**react-pptx**](https://github.com/extend-ai/react-pptx) (MIT) — the WASM parser and the
  React rendering layer. It parses and paints the presentation; LuoCast layers its
  animation engine, triggers, highlights, flip un-mirroring, script sizing, table
  corrections and in-deck hyperlinks on top.
- [**duke-slides**](https://crates.io/crates/duke-slides) (MIT) — the OOXML parsing crate
  underneath react-pptx.

Other dependencies: Tauri, React, pdf.js, calamine, Vite.

## Licence

See [LICENSE](LICENSE). Third-party licences are listed in `THIRD_PARTY_NOTICES.md` and
`src/renderer/public/assets/pptx/Office-Font-Licenses.txt`.
