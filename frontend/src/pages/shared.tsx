import { type ReactNode } from 'react'
import { api, catLabel, type Swap } from '../api'
import { fmtDateTime, fmtSecs, modeLabel, typeLabel } from '../format'
import { useData } from '../live'
import { Badge, Card, Drawer, Empty, ErrorBanner, Loading } from '../ui'
import { StepTable } from '../swapui'

interface Alert { severity: string; type: string; title: string; detail: string; note: string }
interface AlertRes { alerts: Alert[]; counts: Record<string, number>; disclaimer: string }

export function AlertsPanel({ limit }: { limit?: number }) {
  const { data, error, loading } = useData(() => api.get<AlertRes>('/anomalies'), [], { poll: 20000 })
  const alerts = data ? (limit ? data.alerts.slice(0, limit) : data.alerts) : []
  return (
    <Card title="Engineering alerts" actions={data && <span className="row" style={{ gap: 6 }}>{Object.entries(data.counts).map(([k, v]) => <Badge key={k} status={k} label={`${v} ${k}`} />)}</span>}>
      <ErrorBanner error={error} />
      {loading && !data ? <Loading /> : !alerts.length ? <Empty title="No anomalies detected" text="Detected patterns will appear here for engineering review." /> : (
        <div className="stack" style={{ gap: 8 }}>
          {alerts.map((a, i) => (
            <div key={i} className={`alert ${a.severity}`}>
              <Badge status={a.severity} nodot />
              <div><b>{a.title}</b><div className="muted small">{a.detail}</div></div>
            </div>
          ))}
          {limit && data && data.alerts.length > limit && <a className="small" href="#/failures">View all {data.alerts.length} alerts →</a>}
          <div className="dim small">{data?.disclaimer}</div>
        </div>
      )}
    </Card>
  )
}

export function SwapTable({ items, onRow, compact }: { items: Swap[]; onRow?: (s: Swap) => void; compact?: boolean }) {
  if (!items.length) return <Empty title="No transactions" text="Nothing matches the current filters." />
  return (
    <div className="tbl-wrap">
      <table>
        <thead><tr><th>Transaction</th><th>VIN</th><th>Type</th><th>Mode</th><th>BP</th>{!compact && <th>Station</th>}<th>Started</th><th>Ended</th><th className="num">Duration</th><th>Result</th>{!compact && <th>Failure</th>}</tr></thead>
        <tbody>
          {items.map((s) => (
            <tr key={s.txn_id} className={onRow ? 'click' : ''} onClick={() => onRow?.(s)}>
              <td className="mono small">{s.txn_id}</td><td className="mono">{s.vin}</td>
              <td>{typeLabel(s.vehicle_type)}</td><td>{modeLabel(s.swap_mode)}</td><td>{s.bp_config} BP</td>
              {!compact && <td>{s.station ?? <span className="dim">—</span>}</td>}
              <td>{fmtDateTime(s.start_ts)}</td><td>{fmtDateTime(s.end_ts)}</td>
              <td className="num">{fmtSecs(s.duration_sec)}</td><td><Badge status={s.status} /></td>
              {!compact && <td className="small">{s.failure_reason ? <span title={s.failure_description ?? ''}>{s.failure_reason}{s.error_code && <span className="mono dim"> [{s.error_code}]</span>}</span> : <span className="dim">—</span>}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const KV = ({ k, children }: { k: string; children: ReactNode }) => <><dt>{k}</dt><dd>{children}</dd></>
export function SwapDrawer({ swap, onClose }: { swap: Swap | null; onClose: () => void }) {
  return (
    <Drawer open={!!swap} onClose={onClose}>
      {swap && (
        <div className="stack">
          <div><h2 style={{ fontSize: 18 }} className="mono">{swap.txn_id}</h2><div className="row" style={{ marginTop: 6 }}><Badge status={swap.status} /><Badge status={swap.vehicle_type} nodot /><Badge status={swap.swap_mode} nodot /></div></div>
          <Card title="Transaction"><dl className="kv">
            <KV k="VIN"><span className="mono">{swap.vin}</span></KV><KV k="Session">{swap.session_code ?? swap.session_id}</KV>
            <KV k="BP configuration">{swap.bp_config} BP</KV><KV k="Station">{swap.station ?? '—'}</KV>
            <KV k="CNC transaction ID">{swap.external_txn_id ?? '—'}</KV>
            <KV k="Start (server)">{fmtDateTime(swap.start_ts)}</KV><KV k="End (server)">{fmtDateTime(swap.end_ts)}</KV>
            <KV k="Duration">{swap.duration_sec !== null ? `${swap.duration_sec.toFixed(1)} s (${fmtSecs(swap.duration_sec)})` : '—'}</KV>
          </dl></Card>
          {!!swap.steps?.length && <Card title="Step timeline"><StepTable steps={swap.steps} /></Card>}
          {swap.status === 'FAILED' && (
            <Card title="Failure"><dl className="kv">
              <KV k="Classification">{catLabel(swap.failure_category)}</KV><KV k="Reason">{swap.failure_reason}</KV>
              <KV k="Error code">{swap.error_code ?? '—'}</KV><KV k="Description">{swap.failure_description ?? '—'}</KV>
            </dl></Card>
          )}
          {swap.status === 'VOIDED' && <div className="banner warn">Voided: {swap.void_reason}</div>}
          {swap.remarks && <Card title="Tester remarks"><div>{swap.remarks}</div></Card>}
        </div>
      )}
    </Drawer>
  )
}
