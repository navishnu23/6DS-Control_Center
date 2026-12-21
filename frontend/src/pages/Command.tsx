/** Command-center panels for the Overview: live fleet, real-time activity, station monitoring, CNC summary. Real data only. */
import { AnimatePresence, motion } from 'framer-motion'
import { api, type TLEvent, type Vehicle } from '../api'
import { fmtClock, fmtTime } from '../format'
import { useData, useNow } from '../live'
import { SPRING_SOFT } from '../motion'
import { Card, Empty } from '../ui'

const TONE: Record<string, string> = { AVAILABLE: 'green', IN_PROGRESS: 'blue', AWAITING: 'amber', COOLDOWN: 'amber', FAILED: 'red', INACTIVE: 'grey' }
const LABEL: Record<string, string> = { AVAILABLE: 'Available', IN_PROGRESS: 'Swap running', AWAITING: 'Awaiting result', COOLDOWN: 'Cooldown', FAILED: 'Failed', INACTIVE: 'Inactive' }

function liveKey(v: Vehicle, now: number) {
  const cooling = v.cooldown_active && !!v.cooldown_until && Date.parse(v.cooldown_until) > now
  if (v.status === 'IN_PROGRESS') return v.awaiting_result ? 'AWAITING' : 'IN_PROGRESS'
  if (!cooling && (v.status === 'COOLDOWN' || v.status === 'FAILED')) return 'AVAILABLE'
  return v.status
}

/** Small countdown dial for the 900 s VIN cooldown. */
function Countdown({ until, now, tone }: { until: string; now: number; tone: string }) {
  const rem = Math.max(0, (Date.parse(until) - now) / 1000)
  const R = 15, C = 2 * Math.PI * R
  return (
    <span className={`cdial t-${tone}`} title={`Next swap allowed at ${fmtTime(until)}`}>
      <svg width="38" height="38" viewBox="0 0 38 38" aria-hidden="true">
        <circle cx="19" cy="19" r={R} fill="none" stroke="#1a2027" strokeWidth="3" />
        <circle cx="19" cy="19" r={R} fill="none" stroke="var(--t)" strokeWidth="3" strokeLinecap="round" strokeDasharray={C}
          strokeDashoffset={C * (1 - rem / 900)} transform="rotate(-90 19 19)" style={{ transition: 'stroke-dashoffset 1s linear' }} />
      </svg>
      <em className="mono">{fmtClock(rem)}</em>
    </span>
  )
}

export function FleetStrip() {
  const now = useNow(1000)
  const { data } = useData(() => api.get<{ vehicles: Vehicle[] }>('/monitor'), [], { poll: 8000 })
  const list = data?.vehicles ?? []
  return (
    <Card title="Live fleet" actions={<a className="small" href="#/monitor">Open live monitor →</a>}>
      {!list.length ? <Empty title="No vehicles yet" text="Registered vehicles appear here with their live status." /> : (
        <div className="fleet-strip">
          {list.map((v) => {
            const k = liveKey(v, now)
            const cur = v.current_swap
            const done = cur?.steps?.filter((s) => s.kind === 'step' && s.done).length ?? 0
            const total = cur?.steps?.filter((s) => s.kind === 'step').length ?? 0
            return (
              <motion.a layout key={v.vin} href="#/monitor" className={`fs-tile t-${TONE[k]}`} transition={SPRING_SOFT} title={`${v.vin} · ${LABEL[k]}`}>
                <span className="fs-top"><i className="glow-dot" /><b className="mono">…{v.vin.slice(-6)}</b>
                  <span className={`fs-mode ${v.display_mode === 'ONLINE' ? 'on' : ''}`} title={v.display_mode === 'ONLINE' ? 'Online mode' : 'Offline mode'}>{v.display_mode === 'ONLINE' ? 'ON' : 'OFF'}</span></span>
                <span className="fs-state">{LABEL[k]}</span>
                {k === 'IN_PROGRESS' && cur && <span className="fs-run"><span className="mono">{fmtClock((now - Date.parse(cur.start_ts)) / 1000)}</span><span className="fs-bar"><i style={{ width: `${total ? (done / total) * 100 : 0}%` }} /></span></span>}
                {(k === 'COOLDOWN' || k === 'FAILED' || k === 'AWAITING') && v.cooldown_until && Date.parse(v.cooldown_until) > now && <Countdown until={v.cooldown_until} now={now} tone={TONE[k]} />}
                {k === 'AVAILABLE' && <span className="fs-ready">Ready</span>}
              </motion.a>
            )
          })}
        </div>
      )}
    </Card>
  )
}

export function ActivityFeed() {
  const { data } = useData(() => api.get<{ events: TLEvent[] }>('/timeline', { limit: 9 }), [], { poll: 8000 })
  const ev = (data?.events ?? []).filter((e) => !e.projected).slice(0, 7)
  return (
    <Card title="Real-time activity" actions={<a className="small" href="#/timeline">Timeline →</a>}>
      {!ev.length ? <Empty title="No activity yet" /> : (
        <ul className="feed">
          <AnimatePresence initial={false}>
            {ev.map((e) => (
              <motion.li key={e.txn_id + e.kind + e.ts} layout initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={SPRING_SOFT} className={`fe t-${e.tone === 'ok' ? 'green' : e.tone === 'fail' ? 'red' : e.tone === 'warn' ? 'amber' : e.tone === 'start' ? 'blue' : 'cyan'}`}>
                <i className="glow-dot" />
                <span className="fe-main"><b>{e.label}</b><span className="mono dim">…{e.vin.slice(-6)}</span></span>
                <span className="mono dim fe-t">{fmtTime(e.ts)}</span>
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      )}
    </Card>
  )
}

interface G { attempts: number; successes: number; failures: number; success_rate: number | null; avg_duration_sec: number | null }
interface StationRow extends G { station: string; online: G; offline: G; vehicles: number }

export function StationMonitor({ params }: { params: Record<string, string | number> }) {
  const { data } = useData(() => api.get<{ items: StationRow[] }>('/analytics/stations', params), [JSON.stringify(params)])
  const rows = (data?.items ?? []).slice().sort((a, b) => b.attempts - a.attempts).slice(0, 6)
  const max = Math.max(1, ...rows.map((r) => r.attempts))
  return (
    <Card title="Station monitoring · online / offline" actions={<a className="small" href="#/stations">Stations →</a>}>
      {!rows.length ? <Empty title="No station activity yet" text="Swaps with a station name appear here." /> : (
        <div className="stations">
          {rows.map((r) => (
            <div key={r.station} className="st-row">
              <span className="st-name"><i className={`glow-dot t-${r.success_rate === null ? 'grey' : r.success_rate >= 90 ? 'green' : r.success_rate >= 70 ? 'amber' : 'red'}`} /><b className="mono">{r.station}</b></span>
              <span className="st-split" title={`${r.online.attempts} online · ${r.offline.attempts} offline swaps`}>
                <i className="on" style={{ width: `${(r.online.attempts / max) * 100}%` }} /><i className="off" style={{ width: `${(r.offline.attempts / max) * 100}%` }} />
              </span>
              <span className="mono st-n">{r.online.attempts}<span className="dim"> / </span>{r.offline.attempts}</span>
              <span className="mono st-rate">{r.success_rate === null ? '—' : `${r.success_rate.toFixed(0)}%`}</span>
            </div>
          ))}
          <div className="st-key"><span><i className="on" />Online swaps</span><span><i className="off" />Offline swaps</span><span className="right">success rate</span></div>
        </div>
      )}
    </Card>
  )
}

interface CmpSummary { total_manual: number; total_cnc: number; matched: number; mismatch: number; manual_only: number; cnc_only: number; review_required: number }
const CLASSES: { k: keyof CmpSummary; label: string; tone: string }[] = [
  { k: 'matched', label: 'Matched', tone: 'green' }, { k: 'mismatch', label: 'Mismatch', tone: 'red' },
  { k: 'manual_only', label: 'Manual only', tone: 'blue' }, { k: 'cnc_only', label: 'CNC only', tone: 'amber' }, { k: 'review_required', label: 'Review', tone: 'cyan' },
]

export function CncSummary() {
  const { data } = useData(() => api.get<{ summary: CmpSummary }>('/compare'), [], { poll: 30000 })
  const s = data?.summary
  const total = s ? CLASSES.reduce((a, c) => a + (s[c.k] as number), 0) : 0
  return (
    <Card title="CNC comparison summary" actions={<a className="small" href="#/cnc-compare">Compare →</a>}>
      {!s || !total ? <Empty title="No comparison yet" text="Import a CNC export to reconcile it with manual records." /> : (
        <div className="cnc-sum">
          <div className="cs-bar">{CLASSES.map((c) => (s[c.k] as number) > 0 && <motion.i key={c.k} className={`t-${c.tone}`} initial={{ width: 0 }} animate={{ width: `${((s[c.k] as number) / total) * 100}%` }} transition={SPRING_SOFT} title={`${c.label}: ${s[c.k]}`} />)}</div>
          <div className="cs-grid">
            {CLASSES.map((c) => <div key={c.k} className={`cs-cell t-${c.tone}`}><i className="glow-dot" /><span>{c.label}</span><b className="mono">{s[c.k] as number}</b></div>)}
          </div>
          <div className="dim small">{s.total_manual} manual records · {s.total_cnc} CNC records</div>
        </div>
      )}
    </Card>
  )
}
