import { createContext, useCallback, useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { api, ApiError } from './api'

export type Role = 'VIEWER' | 'ENGINEER' | 'ADMIN'
export interface User {
  id: number; username: string; display_name: string; role: Role; role_label: string; active: boolean
  must_change_password: boolean; last_login_at?: string | null; created_at?: string
}
const LEVEL: Record<Role, number> = { VIEWER: 0, ENGINEER: 1, ADMIN: 2 }

interface AuthCtx {
  user: User | null
  authEnabled: boolean
  can: (role: Role) => boolean
  logout: () => Promise<void>
  refresh: () => Promise<void>
}
const Ctx = createContext<AuthCtx>({ user: null, authEnabled: true, can: () => false, logout: async () => {}, refresh: async () => {} })
export const useAuth = () => useContext(Ctx)

/** Signs the user in before anything else loads (no data is requested until the session is valid). */
export function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<'loading' | 'out' | 'in' | 'down'>('loading')
  const [user, setUser] = useState<User | null>(null)
  const [authEnabled, setAuthEnabled] = useState(true)

  const refresh = useCallback(async () => {
    try {
      const r = await api.get<{ auth: boolean; user: User }>('/auth/me')
      setAuthEnabled(r.auth); setUser(r.user); setState('in')
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) { setUser(null); setState('out') }
      else setState((s) => (s === 'in' ? s : 'down'))
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])
  // any request answered "please sign in" (session expired, signed out elsewhere, account disabled) → back to login
  useEffect(() => {
    const h = () => { setUser(null); setState('out') }
    window.addEventListener('sixds:signed-out', h)
    return () => window.removeEventListener('sixds:signed-out', h)
  }, [])
  useEffect(() => { document.body.dataset.role = user?.role ?? '' }, [user])

  const logout = useCallback(async () => {
    try { await api.post('/auth/logout') } catch { /* signed out locally anyway */ }
    setUser(null); setState('out')
  }, [])
  const can = useCallback((r: Role) => !!user && LEVEL[user.role] >= LEVEL[r], [user])

  if (state === 'loading') return <Splash text="Connecting…" />
  if (state === 'down') return <Splash text="Cannot reach the 6DS server. Retrying…" retry={refresh} />
  if (state === 'out' || !user) return <Login onDone={refresh} />
  if (user.must_change_password) return <ChangePassword user={user} forced onDone={refresh} onLogout={logout} />
  return <Ctx.Provider value={{ user, authEnabled, can, logout, refresh }}>{children}</Ctx.Provider>
}

function Splash({ text, retry }: { text: string; retry?: () => void }) {
  useEffect(() => {
    if (!retry) return
    const id = setInterval(retry, 4000)
    return () => clearInterval(id)
  }, [retry])
  return (
    <div className="auth-screen">
      <div className="auth-card glass">
        <img className="auth-logo" src="/brand/sun-mobility-logo.png" alt="SUN Mobility" />
        <div className="auth-title"><b>6DS</b> Control Center</div>
        <div className="muted small" role="status">{text}</div>
      </div>
    </div>
  )
}

function Login({ onDone }: { onDone: () => void }) {
  const [username, setU] = useState('')
  const [password, setP] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true)
    try { await api.post('/auth/login', { username: username.trim(), password }); onDone() }
    catch (x) { setErr((x as Error).message); setBusy(false) }
  }
  return (
    <div className="auth-screen">
      <form className="auth-card glass" onSubmit={submit} aria-label="Sign in">
        <img className="auth-logo" src="/brand/sun-mobility-logo.png" alt="SUN Mobility" />
        <div className="auth-title"><b>6DS</b> Control Center</div>
        <label className="field"><span className="lbl">User name</span>
          <input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={username} onChange={(e) => setU(e.target.value)} autoFocus /></label>
        <label className="field"><span className="lbl">Password</span>
          <input name="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setP(e.target.value)} /></label>
        {err && <div className="auth-err" role="alert">{err}</div>}
        <button className="btn primary block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <div className="dim small">Accounts are created by your 6DS administrator.</div>
      </form>
    </div>
  )
}

export function ChangePassword({ user, forced, onDone, onLogout, onCancel }: {
  user: User; forced?: boolean; onDone: () => void; onLogout?: () => void; onCancel?: () => void
}) {
  const [cur, setCur] = useState('')
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null)
    if (pw !== pw2) { setErr('The new passwords do not match'); return }
    setBusy(true)
    try { await api.post('/auth/password', { current_password: cur, new_password: pw }); onDone() }
    catch (x) { setErr((x as Error).message); setBusy(false) }
  }
  const form = (
    <form className={forced ? 'auth-card glass' : 'stack'} onSubmit={submit} aria-label="Change password">
      {forced && <img className="auth-logo" src="/brand/sun-mobility-logo.png" alt="SUN Mobility" />}
      {forced && <div className="auth-title">Choose a new password</div>}
      {forced && <div className="muted small">Signed in as <b>{user.username}</b>. Please replace the temporary password before continuing.</div>}
      <input type="text" name="username" autoComplete="username" value={user.username} readOnly hidden />
      <label className="field"><span className="lbl">Current password</span>
        <input type="password" autoComplete="current-password" required value={cur} onChange={(e) => setCur(e.target.value)} /></label>
      <label className="field"><span className="lbl">New password (10+ characters)</span>
        <input type="password" autoComplete="new-password" required minLength={10} value={pw} onChange={(e) => setPw(e.target.value)} /></label>
      <label className="field"><span className="lbl">Repeat new password</span>
        <input type="password" autoComplete="new-password" required minLength={10} value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>
      {err && <div className="auth-err" role="alert">{err}</div>}
      <div className="row">
        <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Change password'}</button>
        {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}
        {forced && onLogout && <button type="button" className="btn ghost right" onClick={onLogout}>Sign out</button>}
      </div>
    </form>
  )
  return forced ? <div className="auth-screen">{form}</div> : form
}
