// Form-building helpers — keep views readable and consistent.
import { esc, num } from './util'

export interface Opt { value: string | number; label: string; selected?: boolean; disabled?: boolean }

export function input(p: {
  name: string; label: string; type?: string; value?: any; required?: boolean
  placeholder?: string; hint?: string; step?: string; min?: string; max?: string
  readonly?: boolean; id?: string; cls?: string
}): string {
  const t = p.type || 'text'
  return `<div class="field ${p.cls || ''}">
    <label for="${esc(p.id || p.name)}">${esc(p.label)}${p.required ? ' <span class="req">*</span>' : ''}</label>
    <input id="${esc(p.id || p.name)}" name="${esc(p.name)}" type="${t}"
      ${p.value !== undefined && p.value !== null ? `value="${esc(p.value)}"` : ''}
      ${p.required ? 'required' : ''} ${p.readonly ? 'readonly' : ''}
      ${p.step ? `step="${p.step}"` : ''} ${p.min !== undefined ? `min="${p.min}"` : ''} ${p.max !== undefined ? `max="${p.max}"` : ''}
      ${p.placeholder ? `placeholder="${esc(p.placeholder)}"` : ''}>
    ${p.hint ? `<span class="hint">${esc(p.hint)}</span>` : ''}
  </div>`
}

export function select(p: {
  name: string; label: string; options: Opt[]; required?: boolean
  hint?: string; value?: string | number; id?: string; cls?: string
}): string {
  const sel = p.value !== undefined ? String(p.value) : ''
  const opts = p.options
    .map(
      (o) =>
        `<option value="${esc(o.value)}"${String(o.value) === sel || o.selected ? ' selected' : ''}${o.disabled ? ' disabled' : ''}>${esc(o.label)}</option>`
    )
    .join('')
  return `<div class="field ${p.cls || ''}">
    <label for="${esc(p.id || p.name)}">${esc(p.label)}${p.required ? ' <span class="req">*</span>' : ''}</label>
    <select id="${esc(p.id || p.name)}" name="${esc(p.name)}"${p.required ? ' required' : ''}>${opts}</select>
    ${p.hint ? `<span class="hint">${esc(p.hint)}</span>` : ''}
  </div>`
}

export function textarea(p: { name: string; label: string; value?: string; hint?: string; rows?: number }): string {
  return `<div class="field">
    <label for="${esc(p.name)}">${esc(p.label)}</label>
    <textarea id="${esc(p.name)}" name="${esc(p.name)}" rows="${p.rows || 2}">${esc(p.value || '')}</textarea>
    ${p.hint ? `<span class="hint">${esc(p.hint)}</span>` : ''}
  </div>`
}

export function hidden(name: string, value: any): string {
  return `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
}

export function actions(primary = 'Save', secondaryHref?: string, secondaryLabel = 'Cancel'): string {
  return `<div class="form-actions">
    <button type="submit" class="btn btn-primary">${esc(primary)}</button>
    ${secondaryHref ? `<a href="${secondaryHref}" class="btn">${esc(secondaryLabel)}</a>` : ''}
  </div>`
}

export function fields(inner: string, wide = false): string {
  return `<div class="form-grid${wide ? ' wide' : ''}">${inner}</div>`
}

/** Parse a form body into a plain object. */
export async function body(c: any): Promise<Record<string, string>> {
  const ct = c.req.header('content-type') || ''
  const out: Record<string, string> = {}
  if (ct.includes('application/json')) {
    return (await c.req.json()) as any
  }
  const fd = await c.req.formData()
  for (const [k, v] of fd.entries()) out[k] = typeof v === 'string' ? v : ''
  return out
}

export const n = (v: any, d = 0) => num(v, d)

export function moneyInput(name: string, label: string, value?: any, required = false): string {
  return input({ name, label, type: 'number', step: '0.01', min: '0', value, required })
}

export function dateInput(name: string, label: string, value?: string, required = true): string {
  return input({ name, label, type: 'date', value: value || '', required })
}
