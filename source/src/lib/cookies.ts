// Cookie transport for the phone build.
//
// The desktop build sits behind a real HTTP server, so a session cookie is the
// right mechanism there: the browser stores it, marks it httpOnly, and sends it
// back on every request. The phone build has no server and no HTTP exchange —
// the program and the page are the same thing — so the same values are kept in
// the app's own storage instead.
//
// Nothing above this line changes: the session token is still signed with the
// install's own secret and still expires, and the CSRF token is still a second
// random value that has to come back with every form. Only the shelf it sits on
// is different.

const KEY = 'pengfarm.cookies'

function load(): Record<string, string> {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

const values: Record<string, string> = load()

function persist(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(values))
  } catch {
    /* private mode: the session then lasts until the tab closes */
  }
}

export function readCookie(name: string): string | undefined {
  return values[name]
}

export function writeCookie(name: string, value: string, opts?: { maxAge?: number }): void {
  if (opts && typeof opts.maxAge === 'number' && opts.maxAge <= 0) {
    delete values[name]
  } else {
    values[name] = value
  }
  persist()
}

export function forgetCookie(name: string): void {
  delete values[name]
  persist()
}

// The signatures Hono's cookie helper exposes, so the routes and guards that
// already call them do not have to know any of this.
export function getCookie(_c: any, name: string): string | undefined {
  return readCookie(name)
}

export function setCookie(_c: any, name: string, value: string, opts?: { maxAge?: number }): void {
  writeCookie(name, value, opts)
}

export function deleteCookie(_c: any, name: string, _opts?: any): void {
  forgetCookie(name)
}
