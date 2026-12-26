// Paper size for printed documents: vouchers and report pages.
// The owner prints on whatever the farm has — A5 pads, A4 sheets, or a
// thermal receipt roll — so the size is a setting, not a constant.

export interface PaperSize {
  key: string
  label: string
  labelAr: string
  w: number
  h: number
  margin: number
}

export const PAPERS: PaperSize[] = [
  { key: 'a5', label: 'A5 portrait (148 × 210 mm)', labelAr: 'A5 طولي (148 × 210 مم)', w: 148, h: 210, margin: 8 },
  { key: 'a5l', label: 'A5 landscape (210 × 148 mm)', labelAr: 'A5 عرضي (210 × 148 مم)', w: 210, h: 148, margin: 8 },
  { key: 'a4', label: 'A4 portrait (210 × 297 mm)', labelAr: 'A4 طولي (210 × 297 مم)', w: 210, h: 297, margin: 12 },
  { key: 'a4l', label: 'A4 landscape (297 × 210 mm)', labelAr: 'A4 عرضي (297 × 210 مم)', w: 297, h: 210, margin: 10 },
  { key: 'half', label: 'Half A4 / A5 pad (148 × 210 mm, tight margin)', labelAr: 'نص A4 (148 × 210 مم، هوامش ضيقة)', w: 148, h: 210, margin: 5 },
  { key: 'thermal', label: 'Thermal receipt roll (80 mm)', labelAr: 'رول كاشير (80 مم)', w: 80, h: 200, margin: 3 },
  { key: 'custom', label: 'Custom size (enter mm)', labelAr: 'مقاس مخصص (بالمليمتر)', w: 148, h: 210, margin: 8 },
]

export interface Paper {
  key: string
  w: number
  h: number
  margin: number
}

/** Read the paper choice off a query string; unknown values fall back. */
export function resolvePaper(get: (k: string) => string | undefined, fallback = 'a5'): Paper {
  const base = PAPERS.find((p) => p.key === (get('paper') || fallback)) || PAPERS[0]
  const num = (v: string | undefined, d: number) => {
    const n = Number(v)
    return Number.isFinite(n) && n > 0 && n <= 1000 ? n : d
  }
  const custom = base.key === 'custom'
  return {
    key: base.key,
    w: custom ? num(get('w'), 148) : base.w,
    h: custom ? num(get('h'), 210) : base.h,
    margin: num(get('m'), base.margin),
  }
}

export const paperPageCss = (p: Paper) => `@page{size:${p.w}mm ${p.h}mm;margin:${p.margin}mm}`

/** Usable width in mm, used to keep the document inside the page. */
export const paperBodyWidth = (p: Paper) => Math.max(40, p.w - 2 * p.margin)

/** The little size picker shown above a printed document (hidden when printing). */
export function paperBar(p: Paper, baseUrl: string, lang: 'en' | 'ar'): string {
  const L = (en: string, ar: string) => (lang === 'ar' ? ar : en)
  const opts = PAPERS.map(
    (x) => `<option value="${x.key}"${x.key === p.key ? ' selected' : ''}>${escAttr(L(x.label, x.labelAr))}</option>`
  ).join('')
  const custom = p.key === 'custom'
  const field = (name: string, label: string, val: number) =>
    `<label>${escAttr(label)}<input type="number" min="20" max="1000" step="1" name="${name}" value="${val}"${
      custom || name === 'm' ? '' : ' disabled'
    }></label>`
  return `<form class="paper-bar" method="get" action="${escAttr(baseUrl)}">
    <label>${escAttr(L('Paper', 'المقاس'))}<select name="paper" onchange="this.form.querySelectorAll('input[name=w],input[name=h]').forEach(function(i){i.disabled=this.value!=='custom'}.bind(this));this.form.submit()">${opts}</select></label>
    ${field('w', L('Width mm', 'العرض مم'), p.w)}
    ${field('h', L('Height mm', 'الطول مم'), p.h)}
    ${field('m', L('Margin mm', 'الهامش مم'), p.margin)}
    <input type="hidden" name="save" value="1">
    <button type="submit">${escAttr(L('Apply', 'تطبيق'))}</button>
  </form>`
}

const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
