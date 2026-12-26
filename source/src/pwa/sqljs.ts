// SQLite itself, compiled to WebAssembly and loaded from this copy's own files
// (no CDN: the program has to work with the phone in flight mode).
import { ASSET_BASE } from './base'

declare global {
  interface Window {
    initSqlJs?: (opts: { locateFile: (file: string) => string }) => Promise<any>
  }
}

let loading: Promise<any> | null = null

export function loadSqlJs(): Promise<any> {
  if (loading) return loading
  loading = new Promise((resolve, reject) => {
    const start = () => {
      window
        .initSqlJs!({ locateFile: (file: string) => ASSET_BASE + file })
        .then(resolve, (e: any) => reject(new Error('The database engine could not start: ' + (e?.message || e))))
    }
    if (window.initSqlJs) return start()
    const script = document.createElement('script')
    script.src = ASSET_BASE + 'sql-wasm.js'
    script.async = true
    script.onload = start
    script.onerror = () => reject(new Error('Could not load the database engine file (sql-wasm.js).'))
    document.head.appendChild(script)
  })
  return loading
}
