// Where this copy of the program lives.
//
// On GitHub Pages a project site is served from a sub-path (/<repo>/), so the
// root "/" is NOT this program's root. Everything the runtime builds is derived
// from the bundle's own URL, which is the one address that is always right.
const assetDir = new URL('.', import.meta.url).pathname

/** e.g. "/pengfarm-mobile/static/" (always with a trailing slash) */
export const ASSET_BASE = assetDir

/** e.g. "/pengfarm-mobile/" (always with a trailing slash) */
export const BASE = assetDir.replace(/static\/$/, '')

/** Turn a full browser pathname into the app's own path ("/animals"). */
export function toAppPath(pathname: string): string {
  if (BASE !== '/' && pathname.startsWith(BASE)) {
    const rest = pathname.slice(BASE.length - 1)
    return rest.startsWith('/') ? rest : '/' + rest
  }
  if (pathname === BASE) return '/'
  return pathname || '/'
}

/** The URL to show in the address bar for an app path. */
export function toBrowserPath(appPath: string): string {
  const p = appPath.startsWith('/') ? appPath.slice(1) : appPath
  return BASE + p
}
