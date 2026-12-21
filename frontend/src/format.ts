export function fmtClock(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || Number.isNaN(sec)) return '—'
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  const mm = String(m).padStart(2, '0'), ss = String(r).padStart(2, '0')
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}
export function fmtSecs(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return '—'
  const s = Math.round(sec)
  if (s < 60) return `${s}s`
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  return h ? `${h}h ${m}m` : `${m}m ${String(r).padStart(2, '0')}s`
}
const pad = (n: number) => String(n).padStart(2, '0')
export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return `${pad(d.getDate())} ${MON[d.getMonth()]} ${d.getFullYear()}`
}
export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return `${pad(d.getDate())} ${MON[d.getMonth()]} ${fmtTime(iso)}`
}
export const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v}%`)
export const title = (s: string | null | undefined) => (s ? s.charAt(0) + s.slice(1).toLowerCase() : '—')
export const modeLabel = (m: string) => (m === 'ONLINE' ? 'Online' : m === 'OFFLINE' ? 'Offline' : m)
export const typeLabel = (t: string) => (t === 'FLEET' ? 'Fleet' : t === 'RETAIL' ? 'Retail' : t)
export const todayLocal = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
/** local calendar date → ISO instant at local midnight (end=true → following midnight) */
export function localDayToIso(day: string, end = false): string {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d + (end ? 1 : 0), 0, 0, 0, 0).toISOString()
}
