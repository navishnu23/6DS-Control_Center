import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api } from '../api'
import { fmtSecs, modeLabel, typeLabel } from '../format'
import { useData } from '../live'
import { axis, Card, COLORS, Empty, emptyFilters, ErrorBanner, FilterBar, Kpi, Loading, PageHeader, toParams, tooltipStyle } from '../ui'

interface G { key: string | number; attempts: number; successes: number; failures: number; success_rate: number | null; failure_rate: number | null; avg_duration_sec: number | null }
interface Eng {
  summary: G & { min_duration_sec: number | null; max_duration_sec: number | null; p50_duration_sec: number | null; p90_duration_sec: number | null }
  daily: (G & { date: string })[]; hourly: (G & { hour: number })[]; duration_histogram: { bucket: string; count: number }[]
  by_mode: G[]; by_type: G[]; by_bp: G[]
}

function Split({ title, data, label }: { title: string; data: G[]; label: (k: string | number) => string }) {
  const d = data.map((x) => ({ ...x, name: label(x.key) }))
  return (
    <Card title={title}>
      {!d.length ? <Empty title="No data" /> : (
        <ResponsiveContainer width="100%" height={220}>
          <ComposedChart data={d}><CartesianGrid stroke="#1a1a1a" vertical={false} /><XAxis dataKey="name" {...axis} />
            <YAxis yAxisId="l" domain={[0, 100]} unit="%" {...axis} /><YAxis yAxisId="r" orientation="right" unit="s" {...axis} /><Tooltip {...tooltipStyle} /><Legend />
            <Bar yAxisId="l" dataKey="success_rate" name="Success rate %" fill={COLORS.green} radius={[4, 4, 0, 0]} />
            <Bar yAxisId="l" dataKey="failure_rate" name="Failure rate %" fill={COLORS.red} radius={[4, 4, 0, 0]} />
            <Line yAxisId="r" dataKey="avg_duration_sec" name="Avg duration (s)" stroke={COLORS.cyan} strokeWidth={2} /></ComposedChart>
        </ResponsiveContainer>)}
    </Card>
  )
}

export default function Analytics() {
  const [f, setF] = useState(emptyFilters)
  const { data, error, loading } = useData(() => api.get<Eng>('/analytics/engineering', toParams(f)), [JSON.stringify(f)])
  const s = data?.summary
  return (
    <>
      <PageHeader title="Engineering analytics" sub="Duration, throughput and configuration performance from stored transactions." />
      <FilterBar value={f} onChange={setF} fields={['date', 'mode', 'type', 'bp', 'vin', 'station', 'session']} />
      <ErrorBanner error={error} />
      {loading && !data ? <Loading height={300} /> : s && (
        <>
          <div className="grid g-auto">
            <Kpi label="Swap attempts" value={s.attempts} /><Kpi label="Success rate" value={s.success_rate} decimals={1} suffix="%" tone="green" />
            <Kpi label="Average duration" value={s.avg_duration_sec} decimals={1} suffix=" s" hint={fmtSecs(s.avg_duration_sec)} />
            <Kpi label="Median (P50)" value={s.p50_duration_sec} decimals={1} suffix=" s" tone="blue" /><Kpi label="P90 duration" value={s.p90_duration_sec} decimals={1} suffix=" s" tone="amber" />
            <Kpi label="Min / max" value={s.min_duration_sec} decimals={0} suffix={s.max_duration_sec !== null ? ` / ${Math.round(s.max_duration_sec)} s` : ''} tone="grey" />
          </div>
          <div className="grid g2" style={{ marginTop: 16 }}>
            <Card title="Daily throughput & success rate">
              {!data!.daily.length ? <Empty title="No data in range" /> : (
                <ResponsiveContainer width="100%" height={260}><ComposedChart data={data!.daily}><CartesianGrid stroke="#1a1a1a" vertical={false} /><XAxis dataKey="date" {...axis} />
                  <YAxis yAxisId="l" allowDecimals={false} {...axis} /><YAxis yAxisId="r" orientation="right" domain={[0, 100]} unit="%" {...axis} /><Tooltip {...tooltipStyle} /><Legend />
                  <Bar yAxisId="l" dataKey="attempts" name="Attempts" fill={COLORS.blue} radius={[4, 4, 0, 0]} /><Line yAxisId="r" dataKey="success_rate" name="Success rate %" stroke={COLORS.green} strokeWidth={2} dot={{ r: 3 }} /></ComposedChart></ResponsiveContainer>)}
            </Card>
            <Card title="Swap duration distribution">
              <ResponsiveContainer width="100%" height={260}><BarChart data={data!.duration_histogram}><CartesianGrid stroke="#1a1a1a" vertical={false} /><XAxis dataKey="bucket" {...axis} /><YAxis allowDecimals={false} {...axis} /><Tooltip {...tooltipStyle} /><Bar dataKey="count" name="Swaps" fill={COLORS.cyan} radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer>
            </Card>
            <Card title="Average duration per day">
              {!data!.daily.length ? <Empty title="No data in range" /> : <ResponsiveContainer width="100%" height={240}><ComposedChart data={data!.daily}><CartesianGrid stroke="#1a1a1a" vertical={false} /><XAxis dataKey="date" {...axis} /><YAxis unit="s" {...axis} /><Tooltip {...tooltipStyle} /><Line dataKey="avg_duration_sec" name="Avg duration (s)" stroke={COLORS.amber} strokeWidth={2} dot={{ r: 3 }} /></ComposedChart></ResponsiveContainer>}
            </Card>
            <Card title="Activity by hour of day (local)">
              <ResponsiveContainer width="100%" height={240}><BarChart data={data!.hourly}><CartesianGrid stroke="#1a1a1a" vertical={false} /><XAxis dataKey="hour" {...axis} /><YAxis allowDecimals={false} {...axis} /><Tooltip {...tooltipStyle} /><Bar dataKey="attempts" name="Attempts" fill={COLORS.purple} radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer>
            </Card>
            <Split title="Online vs Offline" data={data!.by_mode} label={(k) => modeLabel(String(k))} />
            <Split title="Fleet vs Retail" data={data!.by_type} label={(k) => typeLabel(String(k))} />
            <Split title="BP configuration" data={data!.by_bp} label={(k) => `${k} BP`} />
          </div>
        </>)}
    </>
  )
}
