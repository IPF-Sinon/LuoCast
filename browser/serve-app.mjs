/**
 * Serve the browser harness: the built application plus the courseware.
 *
 * Two jobs. Static files for the page itself, and the archive protocol the app expects:
 * a deck is read as whole bytes and its parts are read by path, exactly as the Tauri shell
 * serves them. Both are answered from the real .pptx files staged in .cache/decks, so the
 * app's own loader, repair pass and timing parse all run unchanged.
 */
import { createServer } from 'node:http'
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve } from 'node:path'
import { unzipSync } from 'fflate'

const root = resolve(process.argv[2] ?? 'out/harness')
const deckDir = resolve(process.argv[3] ?? '.cache/decks')
const port = Number(process.argv[4] ?? 4200)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.pptx': 'application/octet-stream',
  '.bcmap': 'application/octet-stream'
}

/** A path the server is willing to read: inside root, no traversal. */
function safeJoin(base, requestPath) {
  const cleaned = normalize(decodeURIComponent(requestPath)).replace(/^(\.\.[/\\])+/, '')
  const full = join(base, cleaned)
  return full.startsWith(base) ? full : null
}

const archives = new Map()

/** The staged archive for a deck id, or null when there is none. */
function archiveFor(id) {
  if (archives.has(id)) return archives.get(id)
  // The staged file's real extension decides the name; a Word document is not a .pptx.
  const entry = indexEntries.find((item) => item.id === id)
  const names = entry ? [entry.file] : []
  names.push(id + '.pptx', id + '.docx', id + '.pdf', id + '.xlsx')
  let value = null
  for (const name of names) {
    const file = join(deckDir, name)
    if (existsSync(file)) {
      value = readFileSync(file)
      break
    }
  }
  archives.set(id, value)
  return value
}

/** The staged index, read once so an id can be mapped to its real file name. */
const indexEntries = (() => {
  const file = join(deckDir, 'index.json')
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
  } catch {
    return []
  }
})()

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost')
  const pathname = url.pathname

  // The deck index the harness page reads on load.
  if (pathname === '/decks/index.json') {
    const file = join(deckDir, 'index.json')
    if (!existsSync(file)) {
      response.writeHead(404).end('no index')
      return
    }
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    response.end(readFileSync(file))
    return
  }

  // The archive itself, read whole: this is what the loader's transfer step asks for.
  if (pathname.startsWith('/decks/') && /\.(pptx|docx|xlsx|pdf)$/i.test(pathname)) {
    const id = pathname.slice('/decks/'.length).replace(/\.[^.]+$/, '')
    const bytes = archiveFor(id)
    if (!bytes) {
      response.writeHead(404).end('no deck')
      return
    }
    // Range support is not optional here: the app reads a deck in windows so its progress
    // bar reports real bytes, and a host that ignores Range makes that read fail outright.
    const range = request.headers.range
    if (range) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(range)
      if (match) {
        const start = Number(match[1])
        const end = match[2] === '' ? bytes.length - 1 : Math.min(Number(match[2]), bytes.length - 1)
        if (start <= end && start < bytes.length) {
          response.writeHead(206, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(end - start + 1),
            'Content-Range': 'bytes ' + start + '-' + end + '/' + bytes.length,
            'Accept-Ranges': 'bytes'
          })
          response.end(bytes.subarray(start, end + 1))
          return
        }
        response.writeHead(416, { 'Content-Range': 'bytes */' + bytes.length }).end()
        return
      }
    }
    response.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(bytes.length),
      'Accept-Ranges': 'bytes'
    })
    response.end(bytes)
    return
  }

  // One part inside a deck: the loader reads theme, slide and media parts by path.
  if (pathname.startsWith('/parts/')) {
    const rest = pathname.slice('/parts/'.length)
    const slash = rest.indexOf('/')
    const id = slash < 0 ? rest : rest.slice(0, slash)
    const part = decodeURIComponent(slash < 0 ? '' : rest.slice(slash + 1))
    const bytes = archiveFor(id)
    if (!bytes) {
      response.writeHead(404).end('no deck')
      return
    }
    try {
      const files = unzipSync(bytes, { filter: (entry) => entry.name === part })
      const data = files[part]
      if (!data) {
        response.writeHead(404).end('no part')
        return
      }
      const type = part.endsWith('.xml') || part.endsWith('.rels')
        ? 'application/xml; charset=utf-8'
        : MIME[extname(part)] ?? 'application/octet-stream'
      response.writeHead(200, { 'Content-Type': type, 'Content-Length': String(data.length) })
      response.end(data)
    } catch {
      response.writeHead(500).end('bad archive')
    }
    return
  }

  const file = safeJoin(root, pathname === '/' ? '/app.html' : pathname)
  if (!file || !existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404).end('not found')
    return
  }
  response.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' })
  createReadStream(file).pipe(response)
})

server.listen(port, '0.0.0.0', () => {
  console.log('listening on http://0.0.0.0:' + port + ' root=' + root + ' decks=' + deckDir)
})
