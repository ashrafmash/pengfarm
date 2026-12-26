// The database file lives in IndexedDB, as one binary blob.
//
// Why a blob and not a folder of records: the app's storage is a single SQLite
// file. Keeping it as one blob means a save is one atomic write and a load is
// one read, so the phone can never end up with half a database.

const DB_NAME = 'pengfarm'
const STORE = 'files'
const KEY = 'sqlite'

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error || new Error('Could not open the browser database.'))
  })
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode)
        const req = fn(t.objectStore(STORE))
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error || new Error('The browser database refused the write.'))
        t.oncomplete = () => db.close()
      })
  )
}

export async function loadBytes(): Promise<Uint8Array | null> {
  const v = await tx<ArrayBuffer | Uint8Array | undefined>('readonly', (s) => s.get(KEY) as IDBRequest<any>)
  if (!v) return null
  return v instanceof Uint8Array ? v : new Uint8Array(v)
}

export async function saveBytes(bytes: Uint8Array): Promise<void> {
  // A copy, because the view sql.js hands out is a window into its own memory
  // that changes on the next write.
  const copy = new Uint8Array(bytes.length)
  copy.set(bytes)
  await tx('readwrite', (s) => s.put(copy, KEY))
}

/** Ask the browser to keep this data instead of clearing it under storage pressure. */
export async function requestPersistence(): Promise<void> {
  try {
    if (navigator.storage && navigator.storage.persist) await navigator.storage.persist()
  } catch {
    /* not fatal: the data still saves, it is just evictable under pressure */
  }
}

export async function storageEstimate(): Promise<string> {
  try {
    const e = await navigator.storage.estimate()
    if (!e.usage) return ''
    return `${(e.usage / 1048576).toFixed(1)} MB`
  } catch {
    return ''
  }
}
