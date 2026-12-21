import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api } from '../api'
import { fmtDateTime, pct } from '../format'
import { useData } from '../live'
import { axis, Badge, Card, COLORS, Drawer, Empty, emptyFilters, ErrorBanner, FilterBar, Kpi, Loading, PageHeader, toParams, tooltipStyle } from '../ui'
import { SwapDrawer, SwapTable } from './shared'
import type { Swap } from '../api'

interface Perf { attempts: number; successes: number; failures: number; success_rate: number | null; failure_rate: number | null; avg_duration_sec: number | null }
interface P extends Perf { vin: string; label: string | null; vehicle_type: string | null; last_swap_at: string | null; online: Perf; offline: Perf; repeated_failure_reasons: { reason: string; count: number }[]; flags: { type: string; message: string }[] }

export default function VehiclePerf() {
  const [f, setF] = useState(emptyFilters)
  const [vin, setVin] = useState<string | null>(null)
  const [swap, setSwap] = useState<Swap | null>(null)
  const list = useData(() => api.get<{ items: P[]; fleet_avg_duration_sec: number | null }>('/analytics/vehicles', toParams(f)), [JSON.stringify(f)])
  const hist = useData(() => (vin ? api.get<{ profile: P; history: Swap[] }>(`/analytics/vehicles/${vin}`, toParams(f)) : Promise.resolve(null)), [vin, JSON.stringify(f)])
  const items = list.data?.items ?? []
  const flagged = items.filter((i) => i.flags.length)
  return (
    <>
      <PageHeader title="Vehicle performance" sub="Per-vehicle reliability profile. Flags are patterns for engineering review, not confirmed faults." />
      <FilterBar value={f} onChange={setF} fields={['date', 'mode', 'status']} />
      <ErrorBanner error={list.error} />
      {list.loading && !list.data ? <Loading height={260} /> : (
        <>
          {flagged.length > 0 && <Card title={`Vehicles flagged for review (${flagged.length})`}><div className="stack" style={{ gap: 8 }}>{flagged.map((v) => <div key={v.vin} className="alert warning"><div><b className="mono">{v.vin}</b>{v.flags.map((x, i) => <div key={i} className="small muted">⚑ {x.message}</div>)}</div><button className="btn sm right" onClick={() => setVin(v.vin)}>Inspect</button></div>)}</div></Card>}
          <Card title="All vehicles" className="" actions={<span className="dim small">Fleet average duration {list.data?.fleet_avg_duration_sec ?? '—'} s</span>}>
            {!items.length ? <Empty title="No vehicles yet" /> : (
              <div className="tbl-wrap"><table><thead><tr><th>VIN</th><th className="num">Attempts</th><th className="num">Success</th><th className="num">Failed</th><th className="num">Success %</th><th className="num">Failure %</th><th className="num">Avg duration</th><th className="num">Online ✓%</th><th className="num">Offline ✓%</th><th>Last swap</th><th>Flags</th></tr></thead>
                <tbody>{items.map((v) => <tr key={v.vin} className="click" onClick={() => setVin(v.vin)}>
                  <td className="mono">{v.vin}</td><td className="num">{v.attempts}</td><td className="num">{v.successes}</td><td className="num">{v.failures}</td><td className="num">{pct(v.success_rate)}</td><td className="num">{pct(v.failure_rate)}</td>
                  <td className="num">{v.avg_duration_sec ?? '—'}{v.avg_duration_sec !== null && ' s'}</td><td className="num">{pct(v.online.success_rate)}</td><td className="num">{pct(v.offline.success_rate)}</td>
                  <td className="small">{v.last_swap_at ? fmtDateTime(v.last_swap_at) : '—'}</td><td>{v.flags.length ? <Badge status="warning" label={`${v.flags.length} flag${v.flags.length > 1 ? 's' : ''}`} /> : <span className="dim">—</span>}</td></tr>)}</tbody></table></div>)}
          </Card>
          {items.some((i) => i.attempts) && <Card title="Success rate by vehicle" className=""><ResponsiveContainer width="100%" height={Math.max(180, items.length * 30 + 40)}>
            <BarChart data={items.filter((i) => i.attempts)} layout="vertical"><CartesianGrid stroke="#1a1a1a" horizontal={false} /><XAxis type="number" domain={[0, 100]} unit="%" {...axis} /><YAxis type="category" dataKey="vin" width={150} {...axis} /><Tooltip {...tooltipStyle} />
              <Bar dataKey="success_rate" name="Success rate %" radius={[0, 4, 4, 0]}>{items.filter((i) => i.attempts).map((i) => <Cell key={i.vin} fill={(i.success_rate ?? 0) >= 80 ? COLORS.green : (i.success_rate ?? 0) >= 50 ? COLORS.amber : COLORS.red} />)}</Bar></BarChart></ResponsiveContainer></Card>}
        </>)}
      {vin && <PerfDrawer data={hist.data} onClose={() => setVin(null)} onSwap={setSwap} />}
      <SwapDrawer swap={swap} onClose={() => setSwap(null)} />
    </>
  )
}

function PerfDrawer({ data, onClose, onSwap }: { data: { profile: P; history: Swap[] } | null; onClose: () => void; onSwap: (s: Swap) => void }) {
  const [mode, setMode] = useState(''); const [status, setStatus] = useState(''); const [from, setFrom] = useState(''); const [to, setTo] = useState('')
  const p = data?.profile
  const hist = (data?.history ?? []).filter((h) => (!mode || h.swap_mode === mode) && (!status || h.status === status) && (!from || h.start_ts >= new Date(from + 'T00:00:00').toISOString()) && (!to || h.start_ts < new Date(to + 'T23:59:59').toISOString()))
  return (
    <Drawer open onClose={onClose}>
      {!data || !p ? <Loading /> : (
        <div className="stack">
          <h2 className="mono" style={{ fontSize: 18 }}>{p.vin}</h2>
          <div className="grid g2"><Kpi label="Success rate" value={p.success_rate} decimals={1} suffix="%" tone="green" /><Kpi label="Failure rate" value={p.failure_rate} decimals={1} suffix="%" tone="red" />
            <Kpi label="Attempts" value={p.attempts} /><Kpi label="Avg duration" value={p.avg_duration_sec} decimals={1} suffix=" s" /></div>
          <Card title="Online vs offline"><div className="grid g2">{([['Online', p.online], ['Offline', p.offline]] as const).map(([l, x]) => <div key={l}><div className="lbl">{l}</div><b style={{ fontSize: 18 }}>{pct(x.success_rate)}</b> <span className="muted small">{x.attempts} attempts · {x.failures} failed</span></div>)}</div></Card>
          {p.flags.length > 0 && <Card title="Flags for review">{p.flags.map((x, i) => <div key={i} className="small">⚑ {x.message}</div>)}</Card>}
          <Card title="Repeated failure reasons">{!p.repeated_failure_reasons.length ? <span className="muted small">None repeated.</span> : p.repeated_failure_reasons.map((r) => <div key={r.reason} className="row small"><span>{r.reason}</span><Badge status="warning" label={`×${r.count}`} nodot /></div>)}</Card>
          <Card title="History">
            <div className="row" style={{ marginBottom: 10 }}>
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 150 }} aria-label="From date" /><input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ width: 150 }} aria-label="To date" />
              <select value={mode} onChange={(e) => setMode(e.target.value)} style={{ width: 120 }} aria-label="Mode"><option value="">All modes</option><option value="ONLINE">Online</option><option value="OFFLINE">Offline</option></select>
              <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 130 }} aria-label="Status"><option value="">All statuses</option><option value="SUCCESS">Success</option><option value="FAILED">Failed</option></select>
            </div>
            <SwapTable compact items={hist} onRow={onSwap} />
          </Card>
        </div>)}
    </Drawer>
  )
}
