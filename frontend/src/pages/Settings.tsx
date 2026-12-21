import { useEffect, useState } from 'react'
import { api, ApiError } from '../api'
import { fmtDateTime } from '../format'
import { useData } from '../live'
import { useMotionPref } from '../motion'
import { getGfxPref, gfxTier, hasWebGL, setGfxPref, type GfxPref } from '../three/support'

/** 3D quality per device: Auto picks Low on phones / low-memory devices. Applies the next time a 3D view opens. */
function GfxSelect() {
  const [pref, setPref] = useState<GfxPref>(getGfxPref())
  const change = (p: GfxPref) => { setGfxPref(p); setPref(p) }
  return (
    <>
      <label className="row" style={{ marginTop: 14, gap: 10 }}>3D graphics quality
        <select value={pref} onChange={(e) => change(e.target.value as GfxPref)} aria-label="3D graphics quality">
          <option value="auto">Auto</option><option value="high">High</option><option value="low">Low (battery saver)</option>
        </select>
      </label>
      <div className="dim small" style={{ marginTop: 8 }}>Using {gfxTier() === 'low' ? 'Low: no shadows or anti-aliasing, lower resolution' : 'High: shadows and anti-aliasing'} on this device. Takes effect when a 3D view is next opened.</div>
    </>
  )
}
import { Card, ErrorBanner, Field, Loading, Modal, PageHeader, useToast } from '../ui'
import { useAuth, type Role } from '../auth'

interface S { settings: Record<string, number>; cooldown_seconds: number; db_path?: string; max_upload_mb: number }
interface A { id: number; ts: string; actor: string; action: string; entity_type: string; entity_id: string | null; details: string | null }

const FIELDS: { key: string; label: string; hint: string; min: number; max: number }[] = [
  { key: 'compare_tolerance_sec', label: 'CNC comparison tolerance (s)', hint: 'Max start/end/duration difference treated as equal.', min: 0, max: 3600 },
  { key: 'review_window_sec', label: 'Review window (s)', hint: 'Same-VIN candidates outside tolerance but inside this window are flagged for review.', min: 0, max: 86400 },
  { key: 'cnc_tz_offset_min', label: 'Default CNC time zone (min east of UTC)', hint: 'Pre-fills the import form. IST = 330.', min: -840, max: 840 },
  { key: 'long_swap_sec', label: 'Long swap alert threshold (s)', hint: 'Swaps longer than this raise an alert.', min: 30, max: 86400 },
  { key: 'short_swap_sec', label: 'Short swap alert threshold (s)', hint: 'Swaps shorter than this raise an info alert.', min: 0, max: 3600 },
  { key: 'stale_open_sec', label: 'Open-swap alert after (s)', hint: 'A swap left running this long is flagged as incomplete.', min: 60, max: 86400 },
  { key: 'repeat_failure_threshold', label: 'Repeated-failure threshold', hint: 'Occurrences needed to call a failure pattern repeated.', min: 2, max: 50 },
]

interface U { id: number; username: string; display_name: string; role: Role; role_label: string; active: boolean; must_change_password: boolean; last_login_at: string | null }

function UserForm({ initial, onDone, onCancel }: { initial?: U; onDone: () => void; onCancel: () => void }) {
  const toast = useToast()
  const [username, setUsername] = useState(initial?.username ?? '')
  const [name, setName] = useState(initial?.display_name ?? '')
  const [role, setRole] = useState<Role>(initial?.role ?? 'ENGINEER')
  const [active, setActive] = useState(initial?.active ?? true)
  const [pw, setPw] = useState('')
  const [err, setErr] = useState<ApiError | null>(null)
  const save = async () => {
    setErr(null)
    try {
      if (initial) await api.patch(`/users/${initial.id}`, { display_name: name, role, active, ...(pw ? { password: pw } : {}) })
      else await api.post('/users', { username: username.trim(), display_name: name || null, role, password: pw })
      toast({ kind: 'ok', title: initial ? 'User updated' : 'User created', text: pw ? 'They must choose their own password at first sign-in.' : undefined })
      onDone()
    } catch (e) { setErr(e as ApiError) }
  }
  return (
    <div className="stack">
      {!initial && <Field label="User name (sign-in)"><input type="text" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} maxLength={40} /></Field>}
      <Field label="Full name"><input type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
      <Field label="Role" hint="Viewer: read only · Engineer: swaps, vehicles, sessions, CNC · Admin: also users, settings and audit log">
        <select value={role} onChange={(e) => setRole(e.target.value as Role)}><option value="VIEWER">Viewer</option><option value="ENGINEER">Engineer</option><option value="ADMIN">Admin</option></select>
      </Field>
      {initial && <label className="row"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Account active (unticking signs the user out everywhere)</label>}
      <Field label={initial ? 'Reset password (optional, 10+ characters)' : 'Temporary password (10+ characters)'} hint="The user is asked to replace it at first sign-in.">
        <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
      </Field>
      <ErrorBanner error={err} />
      <div className="row"><button className="btn primary" onClick={save}>{initial ? 'Save' : 'Create user'}</button><button className="btn ghost" onClick={onCancel}>Cancel</button></div>
    </div>
  )
}

function UsersCard() {
  const users = useData(() => api.get<{ items: U[] }>('/users'), [], { live: false })
  const [edit, setEdit] = useState<U | 'new' | null>(null)
  return (
    <Card title="Users & roles" actions={<button className="btn sm primary" onClick={() => setEdit('new')}>+ Add user</button>}>
      <ErrorBanner error={users.error} />
      <div className="tbl-wrap"><table><thead><tr><th>User</th><th>Role</th><th>Status</th><th>Last sign-in</th><th /></tr></thead>
        <tbody>{users.data?.items.map((u) => (
          <tr key={u.id}>
            <td><b>{u.display_name}</b><div className="dim small mono">{u.username}</div></td>
            <td><span className={`role-chip r-${u.role}`}>{u.role_label}</span></td>
            <td className="small">{!u.active ? 'Disabled' : u.must_change_password ? 'Must set password' : 'Active'}</td>
            <td className="small">{u.last_login_at ? fmtDateTime(u.last_login_at) : '—'}</td>
            <td><button className="btn sm ghost" onClick={() => setEdit(u)}>Edit</button></td>
          </tr>))}</tbody></table></div>
      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit === 'new' ? 'Add user' : `Edit ${edit ? edit.username : ''}`}>
        {edit && <UserForm initial={edit === 'new' ? undefined : edit} onDone={() => { setEdit(null); users.reload() }} onCancel={() => setEdit(null)} />}
      </Modal>
    </Card>
  )
}

export default function Settings() {
  const toast = useToast()
  const { user, can, authEnabled } = useAuth()
  const admin = can('ADMIN')
  const { reduce, override, setOverride, three, setThree, galaxy, setGalaxy } = useMotionPref()
  const s = useData(() => api.get<S>('/settings'), [], { live: false })
  const audit = useData(() => admin ? api.get<{ items: A[] }>('/audit', { limit: 60 }) : Promise.resolve({ items: [] as A[] }), [admin], { poll: 20000 })
  const health = useData(() => api.get<{ schema_version: number }>('/health'), [], { live: false })
  const [vals, setVals] = useState<Record<string, string>>({})
  const [err, setErr] = useState<ApiError | null>(null)
  useEffect(() => { if (s.data) setVals(Object.fromEntries(Object.entries(s.data.settings).map(([k, v]) => [k, String(v)]))) }, [s.data])
  const save = async () => {
    setErr(null)
    try { await api.put('/settings', Object.fromEntries(Object.entries(vals).map(([k, v]) => [k, Number(v)]))); toast({ kind: 'ok', title: 'Settings saved' }); s.reload(); audit.reload() }
    catch (e) { setErr(e as ApiError) }
  }
  return (
    <>
      <PageHeader title="Settings" sub="Your account, engineering thresholds, users and system information." />
      <div className="grid g2">
        <Card title="Your account">
          <dl className="kv"><dt>Name</dt><dd>{user?.display_name}</dd><dt>User name</dt><dd className="mono">{user?.username}</dd>
            <dt>Role</dt><dd><span className={`role-chip r-${user?.role}`}>{user?.role_label}</span></dd></dl>
          <div className="dim small" style={{ marginTop: 8 }}>{authEnabled ? 'Every change you make is recorded in the audit trail under your user name. Use the menu at the top right to change your password or sign out.' : 'Sign-in is disabled on this server (local test mode).'}</div>
        </Card>
        <Card title="Display & accessibility">
          <label className="row"><input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} /> Reduce motion (animations are also disabled automatically when your OS requests it)</label>
          <div className="dim small" style={{ marginTop: 8 }}>Currently {reduce ? 'reduced' : 'full'} motion. Animations never delay operational controls.</div>
          <label className="row" style={{ marginTop: 14 }}><input type="checkbox" checked={three} onChange={(e) => setThree(e.target.checked)} /> 3D visualisations (fleet deck and energy core)</label>
          <div className="dim small" style={{ marginTop: 8 }}>
            {!three ? 'Off — a static 2D view with the same information is shown.' : hasWebGL() ? `On${reduce ? ' · drawn as still frames while motion is reduced' : ''}.` : 'This device has no hardware-accelerated WebGL, so the static 2D view is used.'}
          </div>
          <label className="row" style={{ marginTop: 14 }}><input type="checkbox" checked={galaxy} onChange={(e) => setGalaxy(e.target.checked)} /> Galaxy background (animated starfield)</label>
          <div className="dim small" style={{ marginTop: 8 }}>{galaxy ? `On${reduce ? ' · shown as a still image while motion is reduced' : ''}.` : 'Off — a calm static backdrop is shown.'}</div>
          <GfxSelect />
        </Card>
        <Card title="Swap rules (fixed)">
          <dl className="kv"><dt>VIN cooldown</dt><dd>{s.data ? `${s.data.cooldown_seconds} s (15 min)` : '…'}</dd><dt>Cooldown anchor</dt><dd>Server swap end timestamp</dd><dt>Concurrent swaps per VIN</dt><dd>1 (database-enforced)</dd><dt>Max CNC upload</dt><dd>{s.data?.max_upload_mb} MB</dd><dt>Schema version</dt><dd>{health.data?.schema_version ?? '…'}</dd></dl>
          <div className="dim small" style={{ marginTop: 8 }}>The cooldown is a strict engineering rule and is intentionally not configurable.</div>
        </Card>
        <Card title="Engineering thresholds" actions={!admin ? <span className="dim small">Admins can change these</span> : undefined}>
          {s.loading && !s.data ? <Loading /> : <div className="stack">{FIELDS.map((f) => <Field key={f.key} label={f.label} hint={f.hint}><input type="number" min={f.min} max={f.max} disabled={!admin} value={vals[f.key] ?? ''} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} /></Field>)}
            <ErrorBanner error={err} />{admin && <button className="btn primary w-only" onClick={save}>Save thresholds</button>}</div>}
        </Card>
      </div>
      {admin && authEnabled && <UsersCard />}
      {admin && <Card title="Audit trail (latest 60)" className="">
        <div className="tbl-wrap" style={{ maxHeight: 420, overflowY: 'auto' }}><table><thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Entity</th><th>Details</th></tr></thead>
          <tbody>{audit.data?.items.map((a) => <tr key={a.id}><td className="small">{fmtDateTime(a.ts)}</td><td>{a.actor}</td><td className="mono small">{a.action}</td><td className="small">{a.entity_type} <span className="mono dim">{a.entity_id}</span></td><td className="small dim" style={{ maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={a.details ?? ''}>{a.details}</td></tr>)}</tbody></table></div>
      </Card>}
    </>
  )
}
