import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Legend, Line, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api } from '../api'
import { fmtDateTime, modeLabel, pct, typeLabel } from '../format'
import { useData } from '../live'
import { axis, Badge, Card, COLORS, Empty, emptyFilters, ErrorBanner, FilterBar, Kpi, Loading, PageHeader, SERIES, toParams, tooltipStyle } from '../ui'
import { AlertsPanel } from './shared'

interface G { key: string | number; attempts: number; failures: number; failure_rate: number | null }
interface Fi {
  totals: { attempts: number; failures: number; failure_rate: number | null; purposeful: number; unexpected: number }
  frequency: { reason: string; count: number; share: number }[]; categories: { category: string; label: string; count: number; share: number }[]
  error_codes: { code: string; count: number; share: number }[]; by_vehicle: (G & { vin: string })[]; by_mode: G[]; by_bp: G[]; by_type: G[]
  trend: { date: string; attempts: number; failures: number; failure_rate: number | null }[]
  repeated_patterns: { scope: string; message: string; count: number }[]
  unexpected_failures: { txn_id: string; vin: string; start_ts: string; failure_reason: string; error_code: string | null; swap_mode: string; bp_config: number; station: string | null }[]
  observations: { title: string; detail: string }[]; disclaimer: string
}

function RateBars({ title, data, label }: { title: string; data: G[]; label: (k: string | number) => string }) {
  const d = data.map((x) => ({ ...x, name: label(x.key) }))
  return (
    <Card title={title}>{!d.length ? <Empty title="No data" /> : (
      <ResponsiveContainer width="100%" height={220}><BarChart data={d}><CartesianGrid stroke="#1a1a1a" vertical={false} /><XAxis dataKey="name" {...axis} /><YAxis domain={[0, 100]} unit="%" {...axis} /><Tooltip {...tooltipStyle} formatter={(v, n, p) => (n === 'Failure rate %' ? [`${v}% (${(p.payload as G).failures}/${(p.payload as G).attempts})`, n] : [v, n])} />
        <Bar dataKey="failure_rate" name="Failure rate %" fill={COLORS.red} radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer>)}</Card>
  )
}

export default function Failures() {
  const [f, setF] = useState(emptyFilters)
  const { data: d, error, loading } = useData(() => api.get<Fi>('/analytics/failures', toParams(f)), [JSON.stringify(f)])
  return (
    <>
      <PageHeader title="Failure intelligence" sub="Pattern detection to support engineering review. Nothing here declares a root cause." />
      <FilterBar value={f} onChange={setF} fields={['date', 'mode', 'type', 'bp', 'vin', 'station']} />
      <ErrorBanner error={error} />
      {loading && !d ? <Loading height={300} /> : d && (
        <>
          <div className="grid g-auto">
            <Kpi label="Failed swaps" value={d.totals.failures} tone="red" hint={`of ${d.totals.attempts} attempts`} /><Kpi label="Failure rate" value={d.totals.failure_rate} decimals={1} suffix="%" tone="red" />
            <Kpi label="Purposeful failures" value={d.totals.purposeful} tone="amber" /><Kpi label="Unexpected failures" value={d.totals.unexpected} tone="red" /><Kpi label="Repeated patterns" value={d.repeated_patterns.length} tone="amber" />
          </div>
          <div className="grid g2" style={{ marginTop: 16 }}>
            <Card title="Observations for engineering review">
              {!d.observations.length ? <Empty title="No notable observations" text="Observations appear when sample sizes are large enough to be meaningful." /> : (
                <div className="stack" style={{ gap: 8 }}>{d.observations.map((o, i) => <div key={i} className="alert info"><div><b>{o.title}</b><div className="small muted">{o.detail}</div></div></div>)}<div className="dim small">{d.disclaimer}</div></div>)}
            </Card>
            <Card title="Repeated failure patterns">
              {!d.repeated_patterns.length ? <Empty title="No repeated patterns" text="Highlighted when the same reason, code or streak recurs." /> : (
                <div className="stack" style={{ gap: 8 }}>{d.repeated_patterns.slice(0, 10).map((p, i) => <div key={i} className="alert warning"><Badge status="warning" label={`×${p.count}`} nodot /><div className="small">{p.message}</div></div>)}</div>)}
            </Card>
            <Card title="Failure category distribution">{!d.categories.length ? <Empty title="No failures" /> : (
              <ResponsiveContainer width="100%" height={260}><PieChart><Pie data={d.categories} dataKey="count" nameKey="label" innerRadius={55} outerRadius={92} paddingAngle={2} stroke="#0a0a0a">{d.categories.map((_, i) => <Cell key={i} fill={SERIES[i % SERIES.length]} />)}</Pie><Tooltip {...tooltipStyle} /><Legend /></PieChart></ResponsiveContainer>)}</Card>
            <Card title="Failure frequency by reason">{!d.frequency.length ? <Empty title="No failures" /> : (
              <ResponsiveContainer width="100%" height={Math.max(200, d.frequency.length * 32 + 40)}><BarChart data={d.frequency} layout="vertical"><CartesianGrid stroke="#1a1a1a" horizontal={false} /><XAxis type="number" allowDecimals={false} {...axis} /><YAxis type="category" dataKey="reason" width={150} {...axis} /><Tooltip {...tooltipStyle} /><Bar dataKey="count" name="Occurrences" fill={COLORS.amber} radius={[0, 4, 4, 0]} /></BarChart></ResponsiveContainer>)}</Card>
            <Card title="Error code frequency">{!d.error_codes.length ? <Empty title="No error codes recorded" /> : (
              <ResponsiveContainer width="100%" height={Math.max(200, d.error_codes.length * 32 + 40)}><BarChart data={d.error_codes} layout="vertical"><CartesianGrid stroke="#1a1a1a" horizontal={false} /><XAxis type="number" allowDecimals={false} {...axis} /><YAxis type="category" dataKey="code" width={110} {...axis} /><Tooltip {...tooltipStyle} /><Bar dataKey="count" name="Occurrences" fill={COLORS.purple} radius={[0, 4, 4, 0]} /></BarChart></ResponsiveContainer>)}</Card>
            <Card title="Failure trend">{!d.trend.length ? <Empty title="No data" /> : (
              <ResponsiveContainer width="100%" height={240}><ComposedChart data={d.trend}><CartesianGrid stroke="#1a1a1a" vertical={false} /><XAxis dataKey="date" {...axis} /><YAxis yAxisId="l" allowDecimals={false} {...axis} /><YAxis yAxisId="r" orientation="right" domain={[0, 100]} unit="%" {...axis} /><Tooltip {...tooltipStyle} /><Legend />
                <Bar yAxisId="l" dataKey="failures" name="Failures" fill={COLORS.red} radius={[4, 4, 0, 0]} /><Line yAxisId="r" dataKey="failure_rate" name="Failure rate %" stroke={COLORS.cyan} strokeWidth={2} dot={{ r: 3 }} /></ComposedChart></ResponsiveContainer>)}</Card>
            <RateBars title="Online vs offline failure rate" data={d.by_mode} label={(k) => modeLabel(String(k))} />
            <RateBars title="BP configuration failure rate" data={d.by_bp} label={(k) => `${k} BP`} />
            <RateBars title="Fleet vs retail failure rate" data={d.by_type} label={(k) => typeLabel(String(k))} />
            <Card title="Vehicle-wise failure comparison">{!d.by_vehicle.length ? <Empty title="No data" /> : (
              <div className="tbl-wrap"><table><thead><tr><th>VIN</th><th className="num">Attempts</th><th className="num">Failed</th><th className="num">Failure %</th></tr></thead><tbody>{d.by_vehicle.map((v) => <tr key={v.vin}><td className="mono">{v.vin}</td><td className="num">{v.attempts}</td><td className="num">{v.failures}</td><td className="num">{pct(v.failure_rate)}</td></tr>)}</tbody></table></div>)}</Card>
          </div>
          <Card title={`Unexpected technical failures (${d.unexpected_failures.length})`} className="">
            {!d.unexpected_failures.length ? <Empty title="None recorded" /> : <div className="tbl-wrap"><table><thead><tr><th>Transaction</th><th>VIN</th><th>When</th><th>Reason</th><th>Code</th><th>Mode</th><th>BP</th><th>Station</th></tr></thead>
              <tbody>{d.unexpected_failures.map((u) => <tr key={u.txn_id}><td className="mono small">{u.txn_id}</td><td className="mono">{u.vin}</td><td>{fmtDateTime(u.start_ts)}</td><td>{u.failure_reason}</td><td className="mono">{u.error_code ?? '—'}</td><td>{modeLabel(u.swap_mode)}</td><td>{u.bp_config} BP</td><td>{u.station ?? '—'}</td></tr>)}</tbody></table></div>}
          </Card>
          <div style={{ marginTop: 14 }}><AlertsPanel /></div>
        </>)}
    </>
  )
}
