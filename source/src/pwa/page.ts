// The page behaviours that used to live in public/static/app.js.
//
// They have to run again after every screen the runtime swaps in, which is why
// they are a function here instead of a script tag the browser executes once.
import { toAppPath } from './base'

export function initPage(): void {
  // A drawer left open would survive the screen swap; close it first.
  document.body.classList.remove('nav-open')
  document.querySelectorAll('[data-nav-toggle]').forEach((node) => {
    node.addEventListener('click', () => document.body.classList.toggle('nav-open'))
  })
  document.querySelectorAll('[data-nav-scrim]').forEach((node) => {
    node.addEventListener('click', () => document.body.classList.remove('nav-open'))
  })
  document.querySelectorAll('#main-nav a').forEach((node) => {
    node.addEventListener('click', () => document.body.classList.remove('nav-open'))
  })

  // ---- 1. screen exports: point Excel / PDF at the screen you are looking at
  const appPath = toAppPath(location.pathname)
  if (!appPath.startsWith('/export')) {
    const here = appPath + location.search
    const q = '?path=' + encodeURIComponent(here)
    document.querySelectorAll('a.exp-btn').forEach((node) => {
      const a = node as HTMLAnchorElement
      const base = (a.getAttribute('href') || '').split('?')[0]
      a.setAttribute('href', base + q)
    })
  }

  // ---- 2. tab panes (Receipt / Payment / Transfer, and any other tab strip)
  document.querySelectorAll('[data-pane]').forEach((node) => {
    const tab = node as HTMLElement
    tab.addEventListener('click', () => {
      const strip = tab.parentElement!
      const container = strip.parentElement!
      const target = tab.getAttribute('data-pane')
      strip.querySelectorAll('[data-pane]').forEach((s) => s.classList.remove('active'))
      tab.classList.add('active')
      container.querySelectorAll('.pane').forEach((p) => {
        const pane = p as HTMLElement
        pane.style.display = pane.id === target ? '' : 'none'
      })
    })
  })

  // ---- 3. cash voucher: category drives the counter-account and invoice block
  const sync = (form: HTMLElement) => {
    const cat = form.querySelector('[data-voucher-cat]') as HTMLSelectElement | null
    if (!cat) return
    const opt = cat.options[cat.selectedIndex]
    if (!opt) return
    const counter = form.querySelector('[data-voucher-counter]') as HTMLInputElement | null
    const code = opt.getAttribute('data-counter')
    if (counter && code) counter.value = code
    const inv = opt.getAttribute('data-inv') || ''
    form.querySelectorAll('.inv-block').forEach((b) => {
      const block = b as HTMLElement
      block.style.display = block.getAttribute('data-inv') === inv ? '' : 'none'
    })
  }
  document.querySelectorAll('[data-voucher-form]').forEach((node) => {
    const form = node as HTMLElement
    const cat = form.querySelector('[data-voucher-cat]') as HTMLSelectElement | null
    if (cat) cat.addEventListener('change', () => sync(form))
    sync(form)
  })
}
