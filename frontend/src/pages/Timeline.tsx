import { useState } from 'react'
import { motion } from 'framer-motion'
import { api, type Session, type TLEvent, type Vehicle } from '../api'
import { fmtDate, fmtTime } from '../format'
import { useData } from '../live'
import { Card, Empty, ErrorBanner, Field, Loading, PageHeader } from '../ui'

const KINDS = ['SWAP_STARTED', 'SWAP_STEP', 'SWAP_COMPLETED', 'SWAP_RESULT', 'FAILURE_RECORDED', 'COOLDOWN_STARTED', 'COOLDOWN_COMPLETED', 'NEXT_SWAP_ALLOWED', 'SWAP_VOIDED']
export default function Timeline() {
  const [vin, setVin] = useState(''); const [session, setSession] = useState(''); const [hidden, setHidden] = useState<string[]>([]); const [asc, setAsc] = useState(false)
  const veh = useData(() => api.get<{ items: Vehicle[] }>('/vehicles'), [], { live: false })
  const ses = useData(() => api.get<{ items: Session[] }>('/sessions'), [], { live: false })
  const { data, error, loading } = useData(() => api.get<{ events: TLEvent[]; total: number }>('/timeline', { vin: vin || undefined, session_id: session || undefined, limit: 600 }), [vin, session], { poll: 10000 })
  let events = (data?.events ?? []).filter((e) => !hidden.includes(e.kind))
  if (asc) events = [...events].reverse()
  const days = new Map<string, TLEvent[]>()
  events.forEach((e) => { const d = fmtDate(e.ts); days.set(d, [...(days.get(d) ?? []), e]) })
  return (
    <>
      <PageHeader title="Engineering timeline" sub={vin ? `Timeline for ${vin}` : session ? 'Test-session timeline' : 'Overall timeline across all vehicles'} />
      <div className="card" style={{ padding: '12px 14px', marginBottom: 14 }}>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <Field label="Vehicle (VIN)"><select value={vin} onChange={(e) => setVin(e.target.value)}><option value="">All vehicles</option>{veh.data?.items.map((v) => <option key={v.vin}>{v.vin}</option>)}</select></Field>
          <Field label="Test session"><select value={session} onChange={(e) => setSession(e.target.value)}><option value="">All sessions</option>{ses.data?.items.map((s) => <option key={s.id} value={s.id}>{s.session_code}</option>)}</select></Field>
          <button className="btn" onClick={() => setAsc(!asc)}>{asc ? '↑ Oldest first' : '↓ Newest first'}</button>
        </div>
        <div className="row" style={{ marginTop: 10 }}>{KINDS.map((k) => <button key={k} className={`chip ${hidden.includes(k) ? '' : 'on'}`} onClick={() => setHidden((h) => (h.includes(k) ? h.filter((x) => x !== k) : [...h, k]))}>{k.replace(/_/g, ' ').toLowerCase()}</button>)}</div>
      </div>
      <ErrorBanner error={error} />
      <Card>
        {loading && !data ? <Loading height={240} /> : !events.length ? <Empty title="No events" text="Events appear as swaps are started and completed." /> : (
          <div className="tl">
            {[...days.entries()].map(([day, evs]) => (
              <div key={day}><div className="tl-day">{day}</div>
                {evs.map((e, i) => (
                  <motion.div key={e.txn_id + e.kind + i} className={`tl-item ${e.tone} ${e.projected ? 'projected' : ''}`} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: Math.min(i, 12) * 0.015 }}>
                    <div className="row"><b>{e.label}</b>{e.projected && <span className="badge b-grey nodot">projected</span>}<span className="mono muted small right">{fmtTime(e.ts)}</span></div>
                    <div className="small"><span className="mono">{e.vin}</span> <span className="muted">· {e.detail}</span> <span className="dim mono">{e.txn_id}</span></div>
                  </motion.div>))}</div>))}
          </div>)}
      </Card>
    </>
  )
}
