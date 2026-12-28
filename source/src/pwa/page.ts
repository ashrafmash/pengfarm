// The page behaviours that used to live in public/static/app.js.
//
// They have to run again after every screen the runtime swaps in, which is why
// they are a function here instead of a script tag the browser executes once.
import { toAppPath } from './base'
import { wireInstall } from './install'

/**
 * Shrink a photo in the page before it is uploaded.
 *
 * Why here and not on the server: the "server" is this page, and a canvas is
 * the only image compressor available to it. A 4 MB phone photo becomes about
 * 150 KB at 1400px and quality 0.72 — sharp enough to read an invoice, small
 * enough that twenty of them still fit in a backup that moves over a phone.
 * Anything the browser cannot decode (HEIC on some Androids) is left alone and
 * the server's size cap decides.
 */
async function shrinkImage(file: File): Promise<File | null> {
  if (!file.type.startsWith('image/')) return null
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image()
      i.onload = () => resolve(i)
      i.onerror = () => reject(new Error('decode failed'))
      i.src = url
    })
    const max = 1400
    const scale = Math.min(1, max / Math.max(img.width || 1, img.height || 1))
    const w = Math.max(1, Math.round((img.width || 1) * scale))
    const h = Math.max(1, Math.round((img.height || 1) * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0, w, h)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.72))
    if (!blob) return null
    const name = file.name.replace(/\.[^.]+$/, '') + '.jpg'
    return new File([blob], name, { type: 'image/jpeg' })
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(url)
  }
}

const kb = (n: number): string => (n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`)

export function initPage(): void {
  // A drawer left open would survive the screen swap; close it first.
  document.body.classList.remove('nav-open')

  // The install button, on every screen that carries one (sign-in, Settings).
  wireInstall()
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
  // ---- 4. attachments: shrink a photo before the form is submitted
  document.querySelectorAll('input[type=file][data-compress]').forEach((node) => {
    const input = node as HTMLInputElement
    const form = input.closest('form')
    const info = form ? (form.querySelector('[data-file-info]') as HTMLElement | null) : null
    const say = (t: string) => {
      if (info) info.textContent = t
    }
    input.addEventListener('change', async () => {
      const f = input.files && input.files[0]
      if (!f) return
      say(`Preparing ${f.name}…`)
      const small = await shrinkImage(f)
      if (small && small.size < f.size) {
        try {
          const dt = new DataTransfer()
          dt.items.add(small)
          input.files = dt.files
          say(`Photo shrunk from ${kb(f.size)} to ${kb(small.size)} and ready to attach.`)
        } catch {
          say(`${f.name} — ${kb(f.size)}. Will be attached as it is.`)
        }
      } else {
        say(`${f.name} — ${kb(f.size)}.`)
      }
    })
  })

  // ---- 5. payroll: keep the net column honest while the boxes are edited
  document.querySelectorAll('form[data-payroll-form]').forEach((node) => {
    const form = node as HTMLFormElement
    const recalc = () => {
      form.querySelectorAll('tr').forEach((tr) => {
        const adv = tr.querySelector('[data-adv]') as HTMLInputElement | null
        const cell = tr.querySelector('[data-net]') as HTMLElement | null
        if (!adv || !cell) return
        const gross = Number(adv.getAttribute('data-gross') || 0)
        const ded = tr.querySelector('[data-ded]') as HTMLInputElement | null
        const net = gross - Number(adv.value || 0) - Number(ded?.value || 0)
        cell.textContent = net.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        cell.className = net < 0 ? 'ta-r neg' : 'ta-r'
      })
    }
    form.addEventListener('input', recalc)
    recalc()
  })

  document.querySelectorAll('[data-voucher-form]').forEach((node) => {
    const form = node as HTMLElement
    const cat = form.querySelector('[data-voucher-cat]') as HTMLSelectElement | null
    if (cat) cat.addEventListener('change', () => sync(form))
    sync(form)
  })
}
