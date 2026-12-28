// Roles and access rules.
//
// One owner per farm is not enough once the program is shared: a vet should not
// post vouchers, and an accountant should not be able to rewrite the chart of
// accounts or take the whole database away. Every rule lives here so the guard,
// the sidebar and the export route all agree.
import type { Context, Next } from 'hono'

export type Role = 'owner' | 'accountant' | 'vet'

export const ROLES: { key: Role; label: string; labelAr: string; blurb: string; blurbAr: string }[] = [
  {
    key: 'owner',
    label: 'Owner',
    labelAr: 'المالك',
    blurb: 'Everything, including users, settings, the chart of accounts and imports.',
    blurbAr: 'كل حاجة: المستخدمين والإعدادات ودليل الحسابات والاستيراد.',
  },
  {
    key: 'accountant',
    label: 'Accountant',
    labelAr: 'محاسب',
    blurb: 'Cash, cheques, purchases, sales, wages, accounting and reports. No users, no master data, no imports.',
    blurbAr: 'الخزينة والشيكات والمشتريات والمبيعات والمرتبات والمحاسبة والتقارير. من غير مستخدمين ولا بيانات أساسية ولا استيراد.',
  },
  {
    key: 'vet',
    label: 'Vet / barn',
    labelAr: 'بيطري / عنبر',
    blurb: 'Animals, weights, feeding and veterinary work. No money screens at all.',
    blurbAr: 'الحيوانات والأوزان والتغذية والبيطري. من غير أي شاشات فلوس.',
  },
]

export const isRole = (v: string): v is Role => ROLES.some((r) => r.key === v)

const ALL: Role[] = ['owner', 'accountant', 'vet']
const MONEY: Role[] = ['owner', 'accountant']
const OWNER: Role[] = ['owner']

// Longest prefix wins, so "/settings/backup" can be stricter than "/settings".
const ACCESS: { prefix: string; roles: Role[] }[] = [
  { prefix: '/settings/backup', roles: OWNER },
  // Restoring wipes the database, so it sits with backup under owner only.
  { prefix: '/settings/restore', roles: OWNER },
  // Going back to a daily copy replaces everything recorded since.
  { prefix: '/settings/snapshots', roles: OWNER },
  // The audit trail names people and what they did; owner only.
  { prefix: '/settings/audit', roles: OWNER },
  { prefix: '/settings', roles: ALL },
  { prefix: '/users', roles: OWNER },
  { prefix: '/imports', roles: OWNER },
  { prefix: '/masters', roles: OWNER },
  { prefix: '/costing', roles: MONEY },
  { prefix: '/finance', roles: MONEY },
  { prefix: '/cheques', roles: MONEY },
  { prefix: '/labour', roles: MONEY },
  { prefix: '/stock', roles: ALL },
  { prefix: '/attachments', roles: ALL },
  { prefix: '/accounting', roles: MONEY },
  { prefix: '/reports', roles: MONEY },
  { prefix: '/purchases', roles: MONEY },
  { prefix: '/sales', roles: MONEY },
  { prefix: '/export', roles: ALL },
  { prefix: '/animals', roles: ALL },
  { prefix: '/weights', roles: ALL },
  { prefix: '/feed', roles: ALL },
  { prefix: '/vet', roles: ALL },
  { prefix: '/', roles: ALL },
]

export function canAccess(role: string, path: string): boolean {
  const p = path.split('?')[0] || '/'
  const hit = ACCESS.filter((a) => p === a.prefix || p.startsWith(a.prefix.endsWith('/') ? a.prefix : a.prefix + '/') || p === a.prefix)
    .sort((a, b) => b.prefix.length - a.prefix.length)[0]
  return hit ? hit.roles.includes((role as Role) || 'vet') : false
}

/** Which role may see a sidebar entry. */
export const navRoles = (href: string): Role[] => {
  const hit = ACCESS.filter((a) => href === a.prefix || href.startsWith(a.prefix + '/')).sort(
    (a, b) => b.prefix.length - a.prefix.length
  )[0]
  return hit ? hit.roles : ALL
}

/** A small, readable 403 page. */
export function forbidden(c: Context, role: string, path: string) {
  const who = ROLES.find((r) => r.key === role)
  return c.html(
    `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Not allowed</title>
<link rel="stylesheet" href="/static/app.css"><link rel="stylesheet" href="/static/style.css"></head>
<body><div class="auth-wrap"><div class="auth-card">
<h1>This screen is not open to your role</h1>
<p class="s">You are signed in as <strong>${who ? who.label : role}</strong>. The page <code>${path}</code> belongs to another role.</p>
<p class="s">Ask the owner to change your role in Users if you need it, or go back to the dashboard.</p>
<p><a class="btn btn-primary" href="/">Back to the dashboard</a> <a class="btn" href="/logout">Sign out</a></p>
</div></div></body></html>`,
    403
  )
}

/**
 * Re-read the signed-in user from the database on every request, so a role
 * change or a deactivation takes effect at once instead of at the next login.
 */
export async function guard(db: D1Database, c: Context, next: Next) {
  const sess = c.get('user') as any
  if (!sess) return next()
  const row = await db
    .prepare(`SELECT id,name,role,is_active FROM users WHERE id=?`)
    .bind(sess.uid)
    .first<{ id: number; name: string; role: string; is_active: number }>()
  if (!row || !row.is_active) {
    c.set('user', null)
    return c.redirect('/login?err=' + encodeURIComponent('Your account is no longer active.'))
  }
  c.set('user', { uid: row.id, name: row.name, role: row.role, exp: sess.exp })
  if (!canAccess(row.role, c.req.path)) return forbidden(c, row.role, c.req.path)
  return next()
}
