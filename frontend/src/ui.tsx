import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, animate, motion } from 'framer-motion'
import { ApiError, api, tzOffsetMin, type Filters, type Session, type Vehicle } from './api'
import { fmtClock, localDayToIso } from './format'
import { useData } from './live'
import { DUR, EASE, useMotionPref } from './motion'

// Mirrors the CSS tokens (index.css :root). Charts use the restrained cyan as their lead series.
export const COLORS = { cyan: '#3fd0e8', green: '#3ddc97', red: '#f26d6d', amber: '#f5b83d', blue: '#4f8cff', purple: '#9d8cff', grey: '#6b7686', pink: '#e879b8' }
export const SERIES = [COLORS.cyan, COLORS.amber, COLORS.purple, COLORS.blue, COLORS.pink, COLORS.green, COLORS.red, COLORS.grey]
export const tooltipStyle = { contentStyle: { background: 'rgba(13,16,20,.96)', border: '1px solid rgba(148,163,184,.2)', borderRadius: 10, fontSize: 12, color: '#e7ecf2', boxShadow: '0 12px 32px rgba(0,0,0,.5)' }, labelStyle: { color: '#8b95a3' }, itemStyle: { color: '#e7ecf2' }, cursor: { fill: 'rgba(63,208,232,.06)' } }
export const axis = { stroke: '#232a33', tick: { fill: '#7d8896', fontSize: 11 } }

// ------------------------------------------------------------------ badges
const STATUS: Record<string, [string, string]> = {
  AVAILABLE: ['b-green', 'Available'], IN_PROGRESS: ['b-blue', 'Swap in progress'], COOLDOWN: ['b-amber', 'Cooldown'],
  FAILED: ['b-red', 'Failed'], INACTIVE: ['b-grey', 'Inactive'], SUCCESS: ['b-green', 'Success'],
  AWAITING_RESULT: ['b-amber', 'Awaiting result'], VOIDED: ['b-grey', 'Voided'], OPEN: ['b-cyan', 'Open'], CLOSED: ['b-grey', 'Closed'],
  MATCHED: ['b-green', 'Matched'], MISMATCH: ['b-red', 'Mismatch'], MANUAL_ONLY: ['b-blue', 'Manual only'],
  CNC_ONLY: ['b-amber', 'CNC only'], REVIEW_REQUIRED: ['b-cyan', 'Review required'],
  COMPLETED: ['b-green', 'Completed'], COMPLETED_WITH_ISSUES: ['b-amber', 'Completed with issues'],
  ONLINE: ['b-cyan', 'Online'], OFFLINE: ['b-grey', 'Offline'], FLEET: ['b-blue', 'Fleet'], RETAIL: ['b-grey', 'Retail'],
  UNKNOWN: ['b-grey', 'Unknown'], critical: ['b-red', 'Critical'], warning: ['b-amber', 'Warning'], info: ['b-cyan', 'Info'],
}
export function Badge({ status, label, nodot }: { status: string; label?: string; nodot?: boolean }) {
  const [cls, text] = STATUS[status] ?? ['b-grey', status]
  return <span className={`badge ${cls}${nodot ? ' nodot' : ''}`}>{label ?? text}</span>
}
export const statusLabel = (s: string) => STATUS[s]?.[1] ?? s

// ------------------------------------------------------------------ primitives
export function Card({ children, className = '', title, actions }: { children: ReactNode; className?: string; title?: ReactNode; actions?: ReactNode }) {
  return (
    <section className={`card ${className}`}>
      {title && <h3><span>{title}</span><span className="grow" />{actions}</h3>}
      {children}
    </section>
  )
}

export function Counter({ value, decimals = 0, suffix }: { value: number | null | undefined; decimals?: number; suffix?: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const prev = useRef(0)
  const { reduce } = useMotionPref()
  const fmt = (v: number) => v.toFixed(decimals)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (value === null || value === undefined) { el.textContent = '—'; return }
    if (reduce) { el.textContent = fmt(value); prev.current = value; return }
    const c = animate(prev.current, value, { duration: 0.7, ease: 'easeOut', onUpdate: (v) => { el.textContent = fmt(v) } })
    prev.current = value
    return () => c.stop()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, reduce, decimals])
  return <><span ref={ref}>{value === null || value === undefined ? '—' : fmt(value)}</span>{value !== null && value !== undefined && suffix && <span className="unit">{suffix}</span>}</>
}

export function Kpi({ label, value, decimals = 0, suffix, tone = 'cyan', hint }: { label: string; value: number | null | undefined; decimals?: number; suffix?: string; tone?: string; hint?: string }) {
  return (
    // entrance is a CSS stagger (.kpi-row / .g-auto children), so rows cascade in without JS timers
    <div className={`card kpi ${tone}`}>
      <div className="label">{label}</div>
      <div className="val"><Counter value={value} decimals={decimals} suffix={suffix} /></div>
      {hint && <div className="hint">{hint}</div>}
    </div>
  )
}

export function Empty({ title, text }: { title: string; text?: string }) {
  return <div className="empty"><b>{title}</b>{text}</div>
}
export function Loading({ height = 120 }: { height?: number }) { return <div className="skeleton" style={{ height }} /> }
export function ErrorBanner({ error }: { error: ApiError | Error | null | string }) {
  if (!error) return null
  return <div className="banner err" role="alert">⚠ <span>{typeof error === 'string' ? error : error.message}</span></div>
}
export function Field({ label, required, children, hint }: { label: string; required?: boolean; children: ReactNode; hint?: string }) {
  return <div className="field"><label>{label}{required && <span className="req"> *</span>}</label>{children}{hint && <span className="dim small">{hint}</span>}</div>
}
export function Seg<T extends string | number>({ value, options, onChange, tone }: { value: T | ''; options: { value: T; label: string; tone?: 'ok' | 'bad' }[]; onChange: (v: T) => void; tone?: boolean }) {
  return (
    <div className="seg" role="group">
      {options.map((o) => (
        <button type="button" key={String(o.value)} className={`${value === o.value ? 'on' : ''} ${value === o.value && tone ? o.tone ?? '' : ''}`} onClick={() => onChange(o.value)} aria-pressed={value === o.value}>{o.label}</button>
      ))}
    </div>
  )
}

// ------------------------------------------------------------------ overlays
export function Modal({ open, onClose, title, children, wide, locked }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean; locked?: boolean }) {
  useEffect(() => {
    if (!open || locked) return
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [open, onClose, locked])
  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="drawer-back" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.14 }} onClick={locked ? undefined : onClose} />
          <motion.div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} initial={{ opacity: 0, y: '-46%', x: '-50%', scale: 0.98 }} animate={{ opacity: 1, y: '-50%', x: '-50%', scale: 1 }} exit={{ opacity: 0, y: '-48%', x: '-50%', scale: 0.99 }} transition={{ duration: DUR.base, ease: EASE }}>
            <h2>{title}</h2>
            {children}
          </motion.div>
        </>
      )}
    </AnimatePresence>
  )
}
export function Drawer({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    if (!open) return
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [open, onClose])
  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="drawer-back" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.14 }} onClick={onClose} />
          <motion.aside className="drawer" initial={{ x: 48, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 48, opacity: 0 }} transition={{ duration: DUR.base, ease: EASE }}>
            <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 6 }}><button className="btn sm ghost" onClick={onClose} aria-label="Close">✕ Close</button></div>
            {children}
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  )
}

// ------------------------------------------------------------------ toasts
interface ToastItem { id: number; kind: 'ok' | 'bad' | 'info'; title: string; text?: string }
const ToastCtx = createContext<(t: Omit<ToastItem, 'id'>) => void>(() => {})
export const useToast = () => useContext(ToastCtx)
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const idRef = useRef(1)
  const push = useCallback((t: Omit<ToastItem, 'id'>) => {
    const id = idRef.current++
    setItems((s) => [...s.slice(-3), { ...t, id }])
    setTimeout(() => setItems((s) => s.filter((x) => x.id !== id)), t.kind === 'bad' ? 7000 : 4000)
  }, [])
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        <AnimatePresence>
          {items.map((t) => (
            <motion.div key={t.id} layout className={`toast ${t.kind}`} initial={{ opacity: 0, x: 32, scale: 0.98 }} animate={{ opacity: 1, x: 0, scale: 1 }} exit={{ opacity: 0, x: 32 }} transition={{ duration: DUR.base, ease: EASE }}>
              <span className="t-ico">{t.kind === 'ok' ? '✓' : t.kind === 'bad' ? '✕' : 'ℹ'}</span>
              <div><b>{t.title}</b>{t.text && <span className="muted">{t.text}</span>}</div>
              <i className="t-life" style={{ animationDuration: t.kind === 'bad' ? '7s' : '4s' }} />
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastCtx.Provider>
  )
}

// ------------------------------------------------------------------ timers
export function Elapsed({ start, end, now }: { start: string; end?: string | null; now: number }) {
  const sec = ((end ? Date.parse(end) : now) - Date.parse(start)) / 1000
  return <>{fmtClock(sec)}</>
}

export function CooldownRing({ until, now, total = 900, color = COLORS.amber }: { until: string; now: number; total?: number; color?: string }) {
  const rem = Math.max(0, (Date.parse(until) - now) / 1000)
  const R = 36, C = 2 * Math.PI * R
  return (
    <div className="ring" role="timer" aria-label={`Cooldown ${fmtClock(rem)} remaining`} style={{ '--ring': color } as React.CSSProperties}>
      <svg width="84" height="84" viewBox="0 0 84 84">
        <circle cx="42" cy="42" r={R} fill="none" stroke="#1a2027" strokeWidth="6" />
        <circle cx="42" cy="42" r={R + 5.5} fill="none" stroke="#1a2027" strokeWidth="1" strokeDasharray="1.5 4.2" />
        <motion.circle className="ring-arc" cx="42" cy="42" r={R} fill="none" stroke={color} strokeWidth="6" strokeLinecap="round" strokeDasharray={C}
          animate={{ strokeDashoffset: C * (1 - rem / total) }} transition={{ duration: 0.25, ease: 'linear' }} />
      </svg>
      <div className="c">{fmtClock(rem)}</div>
    </div>
  )
}

// ------------------------------------------------------------------ filters
export type FilterKey = 'date' | 'mode' | 'type' | 'bp' | 'vin' | 'station' | 'session' | 'status'
export interface FilterState { from: string; to: string; mode: string; type: string; bp: string; vin: string; station: string; session: string; status: string }
export const emptyFilters: FilterState = { from: '', to: '', mode: '', type: '', bp: '', vin: '', station: '', session: '', status: '' }
export function toParams(f: FilterState): Record<string, string | number> {
  const p: Record<string, string | number> = { tz: tzOffsetMin() }
  if (f.from) p.date_from = localDayToIso(f.from)
  if (f.to) p.date_to = localDayToIso(f.to, true)
  if (f.mode) p.mode = f.mode
  if (f.type) p.vehicle_type = f.type
  if (f.bp) p.bp = f.bp
  if (f.vin) p.vin = f.vin
  if (f.station) p.station = f.station
  if (f.session) p.session_id = f.session
  if (f.status) p.status = f.status
  return p
}
export type { Filters }

export function FilterBar({ value, onChange, fields = ['date', 'mode', 'type', 'bp'] }: { value: FilterState; onChange: (f: FilterState) => void; fields?: FilterKey[] }) {
  const set = (k: keyof FilterState, v: string) => onChange({ ...value, [k]: v })
  const need = (k: FilterKey) => fields.includes(k)
  const vehicles = useData(() => api.get<{ items: Vehicle[] }>('/vehicles'), [need('vin')], { live: false })
  const sessions = useData(() => api.get<{ items: Session[] }>('/sessions'), [need('session')], { live: false })
  const stations = useData(() => api.get<{ items: { station: string }[] }>('/analytics/stations'), [need('station')], { live: false })
  const active = Object.values(value).some(Boolean)
  return (
    <div className="card fbar" style={{ padding: '10px 14px', marginBottom: 14 }}>
      <div className="row" style={{ alignItems: 'flex-end', gap: 12 }}>
        {need('date') && <>
          <Field label="From"><input type="date" value={value.from} onChange={(e) => set('from', e.target.value)} max={value.to || undefined} /></Field>
          <Field label="To"><input type="date" value={value.to} onChange={(e) => set('to', e.target.value)} min={value.from || undefined} /></Field>
        </>}
        {need('mode') && <Field label="Mode"><select value={value.mode} onChange={(e) => set('mode', e.target.value)}><option value="">All</option><option value="ONLINE">Online</option><option value="OFFLINE">Offline</option></select></Field>}
        {need('type') && <Field label="Vehicle type"><select value={value.type} onChange={(e) => set('type', e.target.value)}><option value="">All</option><option value="FLEET">Fleet</option><option value="RETAIL">Retail</option></select></Field>}
        {need('bp') && <Field label="BP config"><select value={value.bp} onChange={(e) => set('bp', e.target.value)}><option value="">All</option>{[1, 2, 3].map((b) => <option key={b} value={b}>{b} BP</option>)}</select></Field>}
        {need('vin') && <Field label="VIN"><select value={value.vin} onChange={(e) => set('vin', e.target.value)}><option value="">All</option>{vehicles.data?.items.map((v) => <option key={v.vin} value={v.vin}>{v.vin}</option>)}</select></Field>}
        {need('station') && <Field label="Station"><select value={value.station} onChange={(e) => set('station', e.target.value)}><option value="">All</option>{stations.data?.items.filter((s) => s.station !== '(unassigned)').map((s) => <option key={s.station}>{s.station}</option>)}</select></Field>}
        {need('session') && <Field label="Session"><select value={value.session} onChange={(e) => set('session', e.target.value)}><option value="">All</option>{sessions.data?.items.map((s) => <option key={s.id} value={s.id}>{s.session_code}</option>)}</select></Field>}
        {need('status') && <Field label="Status"><select value={value.status} onChange={(e) => set('status', e.target.value)}><option value="">All</option>{['SUCCESS', 'FAILED', 'IN_PROGRESS', 'AWAITING_RESULT', 'VOIDED'].map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}</select></Field>}
        {active && <button className="btn sm ghost" onClick={() => onChange(emptyFilters)}>Clear filters</button>}
      </div>
    </div>
  )
}

export function PageHeader({ title, sub, actions }: { title: string; sub?: string; actions?: ReactNode }) {
  return (
    <div className="row" style={{ marginBottom: 16, alignItems: 'flex-end' }}>
      <div><h2 className="page-title">{title.split(' ').slice(0, -1).join(' ')} <em>{title.split(' ').slice(-1)[0]}</em></h2>{sub && <div className="muted small" style={{ marginTop: 2 }}>{sub}</div>}</div>
      <div className="right row">{actions}</div>
    </div>
  )
}
