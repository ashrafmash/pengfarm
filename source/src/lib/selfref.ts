// The export routes need to re-render the screen they are exporting, so they
// call the app instance that index.tsx builds. Set once at startup.
let ref: any = null

export function setApp(app: any): void {
  ref = app
}

export function getApp(): any {
  if (!ref) throw new Error('app not initialised')
  return ref
}
