import { useState } from 'react'
import { api, ApiError, type Mode, type Session } from '../api'
import { useAuth } from '../auth'
import { fmtDate, fmtDateTime, fmtSecs, pct, todayLocal } from '../format'
import { useData } from '../live'
import { Badge, Card, Drawer, Empty, ErrorBanner, Field, Kpi, Loading, Modal, PageHeader, useToast } from '../ui'
import { SwapDrawer, SwapTable } from './shared'
import type { Swap } from '../api'

const VIN_OK = /^[A-Z0-9]{17}$/

function SessionForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const toast = useToast()
  const { user } = useAuth()
  const [date, setDate] = useState(todayLocal()); const [eng, setEng] = useState(user?.display_name ?? '')
  const [scope, setScope] = useState(''); const [vins, setVins] = useState(''); const [bps, setBps] = useState<number[]>([])
  const [modes, setModes] = useState<Mode[]>([]); const [remarks, setRemarks] = useState('')
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<ApiError | null>(null)
  const list = vins.split(/[\s,;]+/).map((x) => x.trim().toUpperCase()).filter(Boolean)
  const bad = list.filter((v) => !VIN_OK.test(v))
  const tog = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v])
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null)
    try {
      const s = await api.post<Session>('/sessions', { testing_date: date, engineer: eng, scope, vehicle_list: list, bp_configs: bps, swap_modes: modes, remarks: remarks || null })
      toast({ kind: 'ok', title: 'Test session created', text: s.session_code }); onDone()
    } catch (e2) { setErr(e2 as ApiError) } finally { setBusy(false) }
  }
  return (
    <form className="stack" onSubmit={submit}>
      <div className="grid g2">
        <Field label="Testing date" required><input type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></Field>
        <Field label="Test engineer" required><input type="text" value={eng} onChange={(e) => setEng(e.target.value)} maxLength={80} required /></Field>
      </div>
      <Field label="Testing scope" required><input type="text" value={scope} onChange={(e) => setScope(e.target.value)} maxLength={300} placeholder="e.g. Offline swap validation – firmware 2.4" required /></Field>
      <Field label="Vehicle list" hint="VINs separated by spaces, commas or new lines."><textarea value={vins} onChange={(e) => setVins(e.target.value)} placeholder="HF1NWL500P1502832 …" /></Field>
      {bad.length > 0 && <div className="banner warn">Invalid VIN(s): {bad.join(', ')}</div>}
      <div className="grid g2">
        <Field label="BP configurations"><div className="row">{[1, 2, 3].map((n) => <button type="button" key={n} className={`chip ${bps.includes(n) ? 'on' : ''}`} onClick={() => setBps(tog(bps, n))}>{n} BP</button>)}</div></Field>
        <Field label="Swap modes"><div className="row">{(['ONLINE', 'OFFLINE'] as Mode[]).map((m) => <button type="button" key={m} className={`chip ${modes.includes(m) ? 'on' : ''}`} onClick={() => setModes(tog(modes, m))}>{m === 'ONLINE' ? 'Online' : 'Offline'}</button>)}</div></Field>
      </div>
      <Field label="Session remarks"><textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} maxLength={1000} /></Field>
      <ErrorBanner error={err} />
      <div className="row"><button type="button" className="btn" onClick={onCancel}>Cancel</button><button className="btn primary right" disabled={busy || bad.length > 0 || !scope.trim() || !eng.trim()}>Create session</button></div>
    </form>
  )
}

export default function Sessions() {
  const toast = useToast()
  const { data, error, loading, reload } = useData(() => api.get<{ items: Session[] }>('/sessions'), [])
  const [creating, setCreating] = useState(false)
  const [sel, setSel] = useState<number | null>(null)
  const detail = useData(() => (sel ? api.get<Session>(`/sessions/${sel}`) : Promise.resolve(null)), [sel])
  const [swap, setSwap] = useState<Swap | null>(null)
  const close = async (id: number) => {
    try { await api.post(`/sessions/${id}/close`); toast({ kind: 'ok', title: 'Session closed' }); reload(); detail.reload() }
    catch (e) { toast({ kind: 'bad', title: 'Cannot close session', text: (e as Error).message }) }
  }
  return (
    <>
      <PageHeader title="Test sessions" sub="Every swap transaction belongs to a session." actions={<button className="btn primary w-only" onClick={() => setCreating(true)}>+ New session</button>} />
      <ErrorBanner error={error} />
      <Card>
        {loading && !data ? <Loading /> : !data?.items.length ? <Empty title="No test sessions yet" text="Create a session before starting swaps." /> : (
          <div className="tbl-wrap"><table>
            <thead><tr><th>Session</th><th>Date</th><th>Engineer</th><th>Scope</th><th>Modes / BP</th><th className="num">Attempts</th><th className="num">Success rate</th><th className="num">Avg duration</th><th>Status</th></tr></thead>
            <tbody>{data.items.map((s) => (
              <tr key={s.id} className="click" onClick={() => setSel(s.id)}>
                <td className="mono">{s.session_code}</td><td>{fmtDate(s.testing_date + 'T00:00:00')}</td><td>{s.engineer}</td><td style={{ maxWidth: 260 }}>{s.scope}</td>
                <td className="small muted">{s.swap_modes.map((m) => (m === 'ONLINE' ? 'Online' : 'Offline')).join(' / ') || 'any'} · {s.bp_configs.map((b) => `${b}BP`).join(' ') || 'any'}</td>
                <td className="num">{s.stats.attempts}</td><td className="num">{pct(s.stats.success_rate)}</td><td className="num">{fmtSecs(s.stats.avg_duration_sec)}</td><td><Badge status={s.status} /></td>
              </tr>))}</tbody></table></div>)}
      </Card>
      <Modal open={creating} onClose={() => setCreating(false)} title="New test session" wide><SessionForm onDone={() => { setCreating(false); reload() }} onCancel={() => setCreating(false)} /></Modal>
      <Drawer open={!!sel} onClose={() => setSel(null)}>
        {detail.data && (
          <div className="stack">
            <div><h2 className="mono" style={{ fontSize: 18 }}>{detail.data.session_code}</h2><div className="muted">{detail.data.scope}</div>
              <div className="row small" style={{ marginTop: 6 }}><Badge status={detail.data.status} /><span className="muted">{detail.data.engineer} · {fmtDate(detail.data.testing_date + 'T00:00:00')}</span></div></div>
            <div className="grid g2">
              <Kpi label="Attempts" value={detail.data.stats.attempts} /><Kpi label="Success rate" value={detail.data.stats.success_rate} decimals={1} suffix="%" tone="green" />
              <Kpi label="Successful" value={detail.data.stats.successes} tone="green" /><Kpi label="Failed" value={detail.data.stats.failures} tone="red" />
            </div>
            {detail.data.vehicle_list.length > 0 && <Card title="Vehicle list"><div className="row">{detail.data.vehicle_list.map((v) => <span key={v} className="badge b-grey nodot mono">{v}</span>)}</div></Card>}
            {detail.data.remarks && <Card title="Remarks">{detail.data.remarks}</Card>}
            <Card title="Transactions in this session"><SwapTable compact items={detail.data.swaps ?? []} onRow={setSwap} /></Card>
            <div className="row"><a className="btn" href="#/timeline">Session timeline →</a>
              {detail.data.status === 'OPEN' && <button className="btn right w-only" onClick={() => close(detail.data!.id)}>Close session</button>}</div>
            <div className="dim small">Created {fmtDateTime(detail.data.created_at)}{detail.data.closed_at && ` · closed ${fmtDateTime(detail.data.closed_at)}`}</div>
          </div>
        )}
      </Drawer>
      <SwapDrawer swap={swap} onClose={() => setSwap(null)} />
    </>
  )
}
