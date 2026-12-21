import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api } from '../api'
import { pct } from '../format'
import { useData } from '../live'
import { axis, Badge, Card, COLORS, Empty, emptyFilters, ErrorBanner, FilterBar, Kpi, Loading, PageHeader, toParams, tooltipStyle } from '../ui'

interface Perf { attempts: number; successes: number; failures: number; success_rate: number | null; failure_rate: number | null; avg_duration_sec: number | null }
interface St extends Perf { station: string; vehicles: number; online: Perf; offline: Perf; repeated_issues: { reason: string; count: number }[] }

export default function Stations() {
  const [f, setF] = useState(emptyFilters)
  const [picked, setPicked] = useState<string[]>([])
  const { data, error, loading } = useData(() => api.get<{ items: St[]; assigned_swaps: number; unassigned_swaps: number }>('/analytics/stations', toParams(f)), [JSON.stringify(f)])
  const items = data?.items ?? []
  const named = items.filter((i) => i.station !== '(unassigned)')
  const toggle = (s: string) => setPicked((p) => (p.includes(s) ? p.filter((x) => x !== s) : [...p, s]))
  const cmp = (picked.length >= 2 ? items.filter((i) => picked.includes(i.station)) : named).map((i) => ({ ...i, name: i.station, on_rate: i.online.success_rate, off_rate: i.offline.success_rate }))
  return (
    <>
      <PageHeader title="Station analytics" sub="Station is optional on each transaction; swaps without one are grouped as “unassigned”." />
      <FilterBar value={f} onChange={setF} fields={['date', 'mode', 'type', 'bp']} />
      <ErrorBanner error={error} />
      {loading && !data ? <Loading height={260} /> : (
        <>
          <div className="grid g-auto"><Kpi label="Stations" value={named.length} /><Kpi label="Swaps with a station" value={data?.assigned_swaps} tone="green" /><Kpi label="Swaps without a station" value={data?.unassigned_swaps} tone="grey" /></div>
          {!named.length ? <Card className=""><Empty title="No station data" text="Enter a station when starting a swap (or include it in CNC imports) to see station analytics." /></Card> : (
            <>
              <div className="h-sec">Compare stations</div>
              <div className="row" style={{ marginBottom: 12 }}>{named.map((s) => <button key={s.station} className={`chip ${picked.includes(s.station) ? 'on' : ''}`} onClick={() => toggle(s.station)}>{s.station}</button>)}
                <span className="dim small">{picked.length >= 2 ? `Comparing ${picked.length} stations` : 'Select two or more to compare (showing all)'}</span></div>
              <div className="grid g2">
                <Card title="Success vs failure rate"><ResponsiveContainer width="100%" height={260}><BarChart data={cmp}><CartesianGrid stroke="#1a1a1a" vertical={false} /><XAxis dataKey="name" {...axis} /><YAxis domain={[0, 100]} unit="%" {...axis} /><Tooltip {...tooltipStyle} /><Legend />
                  <Bar dataKey="success_rate" name="Success %" fill={COLORS.green} radius={[4, 4, 0, 0]} /><Bar dataKey="failure_rate" name="Failure %" fill={COLORS.red} radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></Card>
                <Card title="Online vs offline success rate"><ResponsiveContainer width="100%" height={260}><BarChart data={cmp}><CartesianGrid stroke="#1a1a1a" vertical={false} /><XAxis dataKey="name" {...axis} /><YAxis domain={[0, 100]} unit="%" {...axis} /><Tooltip {...tooltipStyle} /><Legend />
                  <Bar dataKey="on_rate" name="Online %" fill={COLORS.cyan} radius={[4, 4, 0, 0]} /><Bar dataKey="off_rate" name="Offline %" fill={COLORS.purple} radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></Card>
                <Card title="Swap counts"><ResponsiveContainer width="100%" height={240}><BarChart data={cmp}><CartesianGrid stroke="#1a1a1a" vertical={false} /><XAxis dataKey="name" {...axis} /><YAxis allowDecimals={false} {...axis} /><Tooltip {...tooltipStyle} /><Bar dataKey="attempts" name="Swaps" fill={COLORS.blue} radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></Card>
                <Card title="Average swap duration"><ResponsiveContainer width="100%" height={240}><BarChart data={cmp}><CartesianGrid stroke="#1a1a1a" vertical={false} /><XAxis dataKey="name" {...axis} /><YAxis unit="s" {...axis} /><Tooltip {...tooltipStyle} /><Bar dataKey="avg_duration_sec" name="Avg duration (s)" fill={COLORS.amber} radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></Card>
              </div>
            </>)}
          <Card title="Station summary" className="">
            <div className="tbl-wrap"><table><thead><tr><th>Station</th><th className="num">Swaps</th><th className="num">Vehicles</th><th className="num">Success %</th><th className="num">Failure %</th><th className="num">Avg duration</th><th className="num">Online ✓%</th><th className="num">Offline ✓%</th><th>Repeated issues</th></tr></thead>
              <tbody>{items.map((s) => <tr key={s.station}><td><b>{s.station}</b></td><td className="num">{s.attempts}</td><td className="num">{s.vehicles}</td><td className="num">{pct(s.success_rate)}</td><td className="num">{pct(s.failure_rate)}</td><td className="num">{s.avg_duration_sec !== null ? `${s.avg_duration_sec} s` : '—'}</td>
                <td className="num">{pct(s.online.success_rate)}</td><td className="num">{pct(s.offline.success_rate)}</td>
                <td className="small">{s.repeated_issues.length ? s.repeated_issues.map((r) => <Badge key={r.reason} status="warning" label={`${r.reason} ×${r.count}`} nodot />) : <span className="dim">—</span>}</td></tr>)}</tbody></table></div>
          </Card>
        </>)}
    </>
  )
}
