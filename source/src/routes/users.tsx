import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table } from '../lib/layout'
import { esc, today } from '../lib/util'
import { body } from '../lib/forms'
import { flashBox } from '../lib/ui'
import { hashPassword } from '../lib/auth'
import { ROLES, isRole } from '../lib/roles'

const app = new Hono<Env>()

// The table select shows the role name only; the long explanation lives in the
// "what each role can open" card, where there is room for it.
const roleOptions = (current: string) =>
  ROLES.map((r) => `<option value="${r.key}"${r.key === current ? ' selected' : ''}>${esc(r.label)}</option>`).join('')

app.get('/', async (c) => {
  const db = c.env.DB
  const me = c.get('user') as any
  const rows = await db
    .prepare(`SELECT id,name,email,role,is_active,created_at FROM users ORDER BY id`)
    .all<any>()
  const owners = (rows.results || []).filter((u: any) => u.role === 'owner' && u.is_active).length

  const list = (rows.results || []).map((u: any) => [
    `${esc(u.name)}${u.id === me?.uid ? ' <span class="badge">you</span>' : ''}`,
    esc(u.email),
    `<span class="badge">${esc(u.role)}</span>`,
    u.is_active ? '<span class="badge ok">active</span>' : '<span class="badge bad">off</span>',
    esc(String(u.created_at || '').slice(0, 10)),
    `<div class="row-actions">
      <form method="post" action="/users/role" style="display:inline">
        <input type="hidden" name="id" value="${u.id}">
        <select name="role" onchange="this.form.submit()">${roleOptions(u.role)}</select>
      </form>
      <form method="post" action="/users/password" style="display:inline">
        <input type="hidden" name="id" value="${u.id}">
        <input type="password" name="password" placeholder="new password" minlength="8" required style="width:130px">
        <button class="btn" type="submit">Reset</button>
      </form>
      ${
        u.is_active
          ? `<form method="post" action="/users/toggle" style="display:inline"><input type="hidden" name="id" value="${u.id}"><input type="hidden" name="active" value="0"><button class="btn" type="submit"${u.id === me?.uid ? ' disabled title="You cannot switch yourself off"' : ''}>Deactivate</button></form>`
          : `<form method="post" action="/users/toggle" style="display:inline"><input type="hidden" name="id" value="${u.id}"><input type="hidden" name="active" value="1"><button class="btn" type="submit">Activate</button></form>`
      }
    </div>`,
  ])

  const roleCards = ROLES.map(
    (r) =>
      `<div class="split-totals"><span><strong>${esc(r.label)}</strong> <span class="muted">${esc(r.key)}</span></span><span class="muted" style="max-width:60%;text-align:right">${esc(r.blurb)}</span></div>`
  ).join('')

  const bodyHtml = `
  ${flashBox(c)}
  ${card(
    'People who can sign in',
    table(['Name', 'Email', 'Role', 'Status', 'Since', 'Actions'], list, {
      empty: 'Only you so far.',
    })
  )}
  ${card(
    'Add a user',
    `<form method="post" action="/users/add">
      <div class="grid-2">
        <div class="field"><label for="name">Name</label><input id="name" name="name" required placeholder="Mahmoud — accountant"></div>
        <div class="field"><label for="email">Email (their login)</label><input id="email" name="email" type="email" required placeholder="mahmoud@farm.local"></div>
        <div class="field"><label for="role">Role</label><select id="role" name="role">${roleOptions('accountant')}</select></div>
        <div class="field"><label for="password">Password (8 characters or more)</label><input id="password" name="password" type="password" minlength="8" required></div>
      </div>
      <p class="hint">Tell them the password yourself; they can change it later on this screen. Every user sees only their own role's screens.</p>
      <div class="actions"><button class="btn btn-primary" type="submit">Create user</button></div>
    </form>`
  )}
  ${card('What each role can open', roleCards + `<p class="hint" style="margin-top:10px">The last active owner cannot be removed or demoted — there are ${owners} active owner${owners === 1 ? '' : 's'} now.</p>`)}
  `
  return c.html(layout({ title: 'Users', active: '/users', subtitle: 'Who can sign in, and what they can open', body: bodyHtml }))
})

app.post('/add', async (c) => {
  const db = c.env.DB
  const b = await body(c)
  const name = String(b.name || '').trim()
  const email = String(b.email || '').trim().toLowerCase()
  const role = String(b.role || 'accountant')
  const password = String(b.password || '')
  try {
    if (!name) throw new Error('Enter a name.')
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email address.')
    if (!isRole(role)) throw new Error('Choose a role.')
    if (password.length < 8) throw new Error('The password must be at least 8 characters.')
    const dup = await db.prepare(`SELECT id FROM users WHERE email=?`).bind(email).first<any>()
    if (dup) throw new Error('That email already has an account.')
    const salt = (crypto.randomUUID() as string).replace(/-/g, '')
    const hash = await hashPassword(password, salt)
    const res = await db
      .prepare(`INSERT INTO users (email,name,role,password_hash,salt) VALUES (?,?,?,?,?)`)
      .bind(email, name, role, hash, salt)
      .run()
    await db
      .prepare(`INSERT INTO audit_log (user_id,user_name,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?)`)
      .bind((c.get('user') as any)?.uid ?? 0, (c.get('user') as any)?.name ?? 'system', 'create', 'user', Number(res.meta.last_row_id), `${email} as ${role}`)
      .run()
    return c.redirect('/users?ok=' + encodeURIComponent(`${name} can now sign in as ${role}.`))
  } catch (e: any) {
    return c.redirect('/users?err=' + encodeURIComponent(e.message))
  }
})

app.post('/role', async (c) => {
  const db = c.env.DB
  const b = await body(c)
  const id = Number(b.id || 0)
  const role = String(b.role || '')
  try {
    if (!isRole(role)) throw new Error('Unknown role.')
    const u = await db.prepare(`SELECT id,role,is_active FROM users WHERE id=?`).bind(id).first<any>()
    if (!u) throw new Error('No such user.')
    if (u.role === 'owner' && role !== 'owner') {
      const owners = await db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role='owner' AND is_active=1`).first<{ n: number }>()
      if ((owners?.n ?? 0) <= 1) throw new Error('This is the last active owner. Make someone else an owner first.')
    }
    await db.prepare(`UPDATE users SET role=? WHERE id=?`).bind(role, id).run()
    return c.redirect('/users?ok=' + encodeURIComponent('Role updated. It applies on their next click.'))
  } catch (e: any) {
    return c.redirect('/users?err=' + encodeURIComponent(e.message))
  }
})

app.post('/password', async (c) => {
  const db = c.env.DB
  const b = await body(c)
  const id = Number(b.id || 0)
  const password = String(b.password || '')
  try {
    if (password.length < 8) throw new Error('The password must be at least 8 characters.')
    const salt = (crypto.randomUUID() as string).replace(/-/g, '')
    const hash = await hashPassword(password, salt)
    const r = await db.prepare(`UPDATE users SET password_hash=?, salt=? WHERE id=?`).bind(hash, salt, id).run()
    if (!r.meta.changes) throw new Error('No such user.')
    return c.redirect('/users?ok=' + encodeURIComponent('Password changed. Give the new one to that person directly.'))
  } catch (e: any) {
    return c.redirect('/users?err=' + encodeURIComponent(e.message))
  }
})

app.post('/toggle', async (c) => {
  const db = c.env.DB
  const b = await body(c)
  const id = Number(b.id || 0)
  const active = String(b.active || '0') === '1' ? 1 : 0
  const me = c.get('user') as any
  try {
    if (id === me?.uid) throw new Error('You cannot switch off your own account.')
    if (!active) {
      const u = await db.prepare(`SELECT role FROM users WHERE id=?`).bind(id).first<any>()
      if (u?.role === 'owner') {
        const owners = await db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role='owner' AND is_active=1`).first<{ n: number }>()
        if ((owners?.n ?? 0) <= 1) throw new Error('This is the last active owner. Add another owner before switching this one off.')
      }
    }
    await db.prepare(`UPDATE users SET is_active=? WHERE id=?`).bind(active, id).run()
    return c.redirect(
      '/users?ok=' + encodeURIComponent(active ? 'User activated.' : 'User deactivated. They cannot sign in now.')
    )
  } catch (e: any) {
    return c.redirect('/users?err=' + encodeURIComponent(e.message))
  }
})

export default app
