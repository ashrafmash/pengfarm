// Local test server. Mirrors GitHub Pages: files under a sub-path, and any
// unknown path answers with the app shell (like Pages' 404.html fallback).
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'

const args = process.argv.slice(2)
const port = Number(args.find((a) => a.startsWith('--port='))?.split('=')[1] || 4173)
const base = args.find((a) => a.startsWith('--base='))?.split('=')[1] || '/'
const root = new URL('../dist', import.meta.url).pathname

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  const path = decodeURIComponent(url.pathname)
  if (!path.startsWith(base)) {
    res.writeHead(404)
    return res.end('not under base')
  }
  let rel = path.slice(base.length)
  if (!rel || rel.endsWith('/')) rel += 'index.html'
  const file = join(root, normalize(rel).replace(/^(\.\.[/\\])+/, ''))
  try {
    const s = await stat(file)
    if (s.isFile()) {
      const body = await readFile(file)
      res.writeHead(200, {
        'content-type': MIME[extname(file)] || 'application/octet-stream',
        'cache-control': 'no-cache',
        'service-worker-allowed': base,
      })
      return res.end(body)
    }
  } catch {
    /* fall through to the shell */
  }
  try {
    const shell = await readFile(join(root, 'index.html'))
    res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache' })
    return res.end(shell)
  } catch {
    res.writeHead(404)
    res.end('not found')
  }
}).listen(port, () => console.log(`serving ${root} at http://localhost:${port}${base}`))
