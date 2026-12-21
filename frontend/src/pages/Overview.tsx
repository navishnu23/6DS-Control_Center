import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Legend, Line, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api, catLabel } from '../api'
import { fmtDateTime, fmtSecs } from '../format'
import { useData } from '../live'
import { Badge, Card, COLORS, Empty, emptyFilters, ErrorBanner, FilterBar, Kpi, Loading, PageHeader, SERIES, toParams, tooltipStyle, axis } from '../ui'
import { AlertsPanel } from './shared'
import { EnergyDeck } from '../three/Decks'
import { ActivityFeed, CncSummary, FleetStrip, StationMonitor } from './Command'

interface StepStats { steps: { key: string; label: string; count: number; avg_since_prev_sec: number | null; min_since_prev_sec: number | null; max_since_prev_sec: number | null; avg_since_start_sec: number }[]; swaps: number; avg_total_sec: number | null; min_total_sec: number | null; max_total_sec: number | null }

function Readout({ title, items, cols }: { title: string; cols: number; items: { l: string; v: number | null; t?: string }[] }) {
  return (
    <Card title={title}>
      <div className="readout" style={{ '--c': cols } as React.CSSProperties}>
        {items.map((i) => <div key={i.l} className={`ro-cell ${i.t ?? ''}`}><span className="ro-l">{i.l}</span><span className="ro-v">{i.v ?? '—'}</span></div>)}
      </div>
    </Card>
  )
}

function StepTimes({ params }: { params: Record<string, string | number> }) {
  const { data } = useData(() => api.get<StepStats>('/analytics/steps', params), [JSON.stringify(params)])
  const rows = (data?.steps ?? []).filter((s) => s.avg_since_prev_sec !== null)
  const maxGap = Math.max(1, ...rows.map((r) => r.avg_since_prev_sec ?? 0))
  return (
    <Card title="Average time per swap step" actions={<span className="dim small">{data?.swaps ?? 0} finished swaps · avg total {fmtSecs(data?.avg_total_sec)}</span>}>
      {!rows.length ? <Empty title="No step data yet" text="Step times appear after swaps are run with the step buttons." /> : (
        <table className="tbl steptbl" data-testid="step-times"><thead><tr><th style={{ width: 28 }}>#</th><th>Step</th><th>Swaps</th><th style={{ width: '28%' }}>Avg from previous</th><th>Min</th><th>Max</th><th>Avg from start</th></tr></thead>
          <tbody>{rows.map((s, i) => <tr key={s.key}><td className="mono dim">{String(i + 2).padStart(2, '0')}</td><td>{s.label}</td><td className="mono">{s.count}</td>
            <td><div className="bar-cell"><span className="bar-track"><span className="bar-fill" style={{ width: `${Math.max(3, ((s.avg_since_prev_sec ?? 0) / maxGap) * 100)}%` }} /></span><span className="mono">{fmtSecs(s.avg_since_prev_sec)}</span></div></td>
            <td className="mono">{fmtSecs(s.min_since_prev_sec)}</td><td className="mono">{fmtSecs(s.max_since_prev_sec)}</td><td className="mono">{fmtSecs(s.avg_since_start_sec)}</td></tr>)}</tbody></table>
      )}
    </Card>
  )
}

interface Ov {
  kpis: Record<string, number | null>
  trend: { date: string; success: number; failed: number; success_rate: number | null }[]
  failure_categories: { category: string; count: number }[]
  bp_distribution: { name: string; value: number }[]
  recent: { txn_id: string; vin: string; swap_mode: string; bp_config: number; status: string; start_ts: string; duration_sec: number | null; failure_reason: string | null }[]
}

export default function Overview() {
  const [f, setF] = useState(emptyFilters)
  const { data, error, loading } = useData(() => api.get<Ov>('/dashboard/overview', toParams(f)), [JSON.stringify(f)])
  const k = data?.kpis
  return (
    <>
      <PageHeader title="Engineering overview" sub="All figures are calculated from stored swap and CNC records." />
      <FilterBar value={f} onChange={setF} fields={['date', 'mode', 'type', 'bp', 'station', 'session']} />
      <ErrorBanner error={error} />
      {loading && !data ? <div className="stack"><Loading height={260} /><div className="grid g4"><Loading /><Loading /><Loading /><Loading /></div></div> : k && (
        <>
          <EnergyDeck d={{
            success: k.successful ?? 0, failed: k.failed ?? 0, rate: k.success_rate,
            bp: [k.bp1 ?? 0, k.bp2 ?? 0, k.bp3 ?? 0], active: k.active_vehicles ?? 0,
            cooling: k.vehicles_in_cooldown ?? 0, available: k.available_vehicles ?? 0, registered: k.registered_vehicles ?? 0,
          }} />
          <div className="h-sec">Live command center</div>
          <div className="cmd-grid">
            <FleetStrip />
            <ActivityFeed />
            <StationMonitor params={toParams(f)} />
            <CncSummary />
          </div>
          <div className="h-sec">Swap performance</div>
          <div className="kpi-row" style={{ '--n': 6 } as React.CSSProperties}>
            <Kpi label="Total swap attempts" value={k.total_attempts} />
            <Kpi label="Successful swaps" value={k.successful} tone="green" />
            <Kpi label="Failed swaps" value={k.failed} tone="red" />
            <Kpi label="Success rate" value={k.success_rate} decimals={1} suffix="%" tone="green" />
            <Kpi label="Failure rate" value={k.failure_rate} decimals={1} suffix="%" tone="red" />
            <Kpi label="Average swap duration" value={k.avg_duration_sec} decimals={1} suffix=" s" hint={k.avg_duration_sec !== null ? fmtSecs(k.avg_duration_sec) : 'no data'} />
          </div>
          <div className="h-sec">Fleet &amp; distribution</div>
          <div className="grid g3 equal">
            <Readout title="Fleet status · live" cols={2} items={[
              { l: 'In progress', v: k.active_vehicles, t: 'blue' }, { l: 'Available', v: k.available_vehicles, t: 'green' },
              { l: 'In cooldown', v: k.vehicles_in_cooldown, t: 'amber' }, { l: 'Registered', v: k.registered_vehicles }]} />
            <Readout title="Vehicle type · swap mode" cols={2} items={[
              { l: 'Fleet', v: k.fleet_swaps }, { l: 'Retail', v: k.retail_swaps },
              { l: 'Online', v: k.online_swaps }, { l: 'Offline', v: k.offline_swaps }]} />
            <Readout title="BP configuration" cols={3} items={[
              { l: '1 BP', v: k.bp1, t: 'blue' }, { l: '2 BP', v: k.bp2, t: 'blue' }, { l: '3 BP', v: k.bp3, t: 'blue' }]} />
          </div>
          <div className="h-sec">Failures &amp; CNC validation</div>
          <div className="kpi-row" style={{ '--n': 5 } as React.CSSProperties}>
            <Kpi label="Purposeful failures" value={k.purposeful_failures} tone="amber" />
            <Kpi label="Unexpected failures" value={k.unexpected_failures} tone="red" />
            <Kpi label="CNC transactions" value={k.cnc_total} />
            <Kpi label="CNC matched" value={k.cnc_matched} tone="green" />
            <Kpi label="CNC mismatches" value={k.cnc_mismatches} tone="red" />
          </div>
          <div className="h-sec">Swap step timing</div>
          <StepTimes params={toParams(f)} />
          <div className="h-sec">Trends &amp; breakdown</div>
          <div className="grid g2">
            <Card title="Daily swap outcomes">
              {!data!.trend.length ? <Empty title="No swaps in range" /> : (
                <ResponsiveContainer width="100%" height={260}>
                  <ComposedChart data={data!.trend}>
                    <CartesianGrid stroke="#1a2027" vertical={false} />
                    <XAxis dataKey="date" {...axis} /><YAxis yAxisId="l" allowDecimals={false} {...axis} /><YAxis yAxisId="r" orientation="right" domain={[0, 100]} unit="%" {...axis} />
                    <Tooltip {...tooltipStyle} /><Legend />
                    <Bar yAxisId="l" dataKey="success" name="Success" stackId="a" fill={COLORS.green} radius={[0, 0, 0, 0]} />
                    <Bar yAxisId="l" dataKey="failed" name="Failed" stackId="a" fill={COLORS.red} radius={[4, 4, 0, 0]} />
                    <Line yAxisId="r" dataKey="success_rate" name="Success rate %" stroke={COLORS.cyan} strokeWidth={2} dot={{ r: 3 }} />
                  </ComposedChart>
                </ResponsiveContainer>
              )}
            </Card>
            <Card title="Failure categories">
              {!data!.failure_categories.length ? <Empty title="No failures recorded" /> : (
                <ResponsiveContainer width="100%" height={260}>
                  <PieChart>
                    <Pie data={data!.failure_categories.map((c) => ({ name: catLabel(c.category), value: c.count }))} dataKey="value" innerRadius={55} outerRadius={90} paddingAngle={2} stroke="#0f1216">
                      {data!.failure_categories.map((_, i) => <Cell key={i} fill={SERIES[i % SERIES.length]} />)}
                    </Pie>
                    <Tooltip {...tooltipStyle} /><Legend />
                  </PieChart>
                </ResponsiveContainer>
              )}
            </Card>
            <Card title="BP configuration distribution">
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={data!.bp_distribution}><CartesianGrid stroke="#1a2027" vertical={false} /><XAxis dataKey="name" {...axis} /><YAxis allowDecimals={false} {...axis} /><Tooltip {...tooltipStyle} /><Bar dataKey="value" name="Swaps" fill={COLORS.cyan} radius={[5, 5, 0, 0]} /></BarChart>
              </ResponsiveContainer>
            </Card>
            <AlertsPanel limit={5} />
          </div>
          <Card title="Latest transactions" className="" actions={<a className="small" href="#/history">Open history →</a>}>
            {!data!.recent.length ? <Empty title="No transactions yet" text="Start a swap from Manual Swap Operations or the Live Swap Monitor." /> : (
              <div className="tbl-wrap"><table><thead><tr><th>Transaction</th><th>VIN</th><th>Mode</th><th>BP</th><th>Started</th><th className="num">Duration</th><th>Status</th></tr></thead>
                <tbody>{data!.recent.map((r) => <tr key={r.txn_id}><td className="mono small">{r.txn_id}</td><td className="mono">{r.vin}</td><td>{r.swap_mode === 'ONLINE' ? 'Online' : 'Offline'}</td><td>{r.bp_config} BP</td><td>{fmtDateTime(r.start_ts)}</td><td className="num">{fmtSecs(r.duration_sec)}</td><td><Badge status={r.status} /></td></tr>)}</tbody></table></div>
            )}
          </Card>
        </>
      )}
    </>
  )
}
