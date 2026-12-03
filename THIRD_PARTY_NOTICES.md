# Third-party notices

LuoCast is MIT licensed. Its PPTX rendering is built on the projects below, and their
licences are reproduced in the packages as installed rather than copied here, so an
upgrade cannot leave a stale copy behind.

## react-pptx

[`@extend-ai/react-pptx`](https://github.com/extend-ai/react-pptx) — MIT.

Provides the WASM presentation parser and the React rendering layer. Everything the app
draws for `.pptx`, `.ppt` and `.odp` goes through it. LuoCast adds the animation and
trigger engine, run-level highlighting, mirrored-group text correction and script-size
correction on top.

Its own notices — which cover the rust-office parser, the chart renderer vendored from
`@extend-ai/react-xlsx`, d3-*, topojson-client, regl, the us-atlas/world-atlas boundary
data and @tanstack/virtual — ship with the package:

```
node_modules/@extend-ai/react-pptx/THIRD_PARTY_NOTICES.md
node_modules/@extend-ai/react-pptx/THIRD_PARTY_LICENSES/
```

## duke-slides

[`duke-slides`](https://crates.io/crates/duke-slides) — MIT. The OOXML parser react-pptx
is built on.

## Bundled fonts

The Office-compatible font subsets shipped with react-pptx (Arimo, Carlito, Cousine,
Tinos, Intel One) are redistributed under their own terms. The licence text is copied
into the build output by `scripts/copy-pptx-assets.mjs` and served at
`assets/pptx/Office-Font-Licenses.txt`.

## Other dependencies

Tauri, React, pdf.js, calamine and Vite are used under their respective licences; see
`package.json`, `src-tauri/Cargo.toml` and each package's own licence file.