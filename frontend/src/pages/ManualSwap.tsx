import { api, type Session, type Swap, type Vehicle } from '../api'
import { fmtDateTime, fmtSecs } from '../format'
import { useData, useNow } from '../live'
import { Badge, Card, COLORS, Elapsed, Empty, ErrorBanner, Loading, PageHeader } from '../ui'
import { modeBadges, StartForm, StepLine, useSwapFlow } from '../swapui'

export default function ManualSwap() {
  const now = useNow(250)
  const veh = useData(() => api.get<{ items: Vehicle[] }>('/vehicles'), [])
  const ses = useData(() => api.get<{ items: Session[] }>('/sessions'), [])
  const recent = useData(() => api.get<{ items: Swap[] }>('/swaps', { limit: 12 }), [])
  const reloadAll = () => { veh.reload(); ses.reload(); recent.reload() }
  const flow = useSwapFlow(reloadAll)
  // exact: every open swap is some vehicle's current_swap (DB guarantees at most one per VIN)
  const active = (veh.data?.items ?? []).filter((v) => v.current_swap).map((v) => ({ ...v.current_swap!, vin: v.vin }))
  const done = (recent.data?.items ?? []).filter((s) => s.status !== 'IN_PROGRESS' && s.status !== 'AWAITING_RESULT')
  return (
    <>
      <PageHeader title="Manual swap operations" sub="Start and end transactions. Timestamps are captured by the server at the moment you click." />
      <ErrorBanner error={veh.error ?? ses.error} />
      <div className="split" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)' }}>
        <Card title="New transaction">
          {veh.loading && !veh.data ? <Loading height={300} /> : (
            <StartForm key={(ses.data?.items.length ?? 0) + ':' + (veh.data?.items.length ?? 0)} vehicles={veh.data?.items ?? []} sessions={ses.data?.items ?? []} now={now} onStarted={reloadAll} />
          )}
        </Card>
        <div className="stack">
          <Card title={`Active transactions (${active.length})`}>
            {!active.length ? <Empty title="No swap in progress" text="Started swaps appear here with a live timer." /> : (
              <div className="stack" style={{ gap: 10 }}>
                {active.map((s) => (
                  <div key={s.txn_id} className="card" style={{ padding: 12, background: 'var(--panel2)' }} data-testid={`active-${s.vin}`}>
                    <div className="row"><b className="mono">{s.vin}</b><span className="right"><Badge status={s.status} label={s.status === 'AWAITING_RESULT' ? 'Awaiting result' : 'Swap in progress'} /></span></div>
                    <div className="row" style={{ margin: '6px 0' }}>{modeBadges(s.swap_mode, s.vehicle_type, s.bp_config)}<span className="dim small mono right">{s.txn_id}</span></div>
                    {s.status === 'IN_PROGRESS' && <div style={{ margin: '8px 0' }}><StepLine swap={s} onStep={(k) => flow.step(s.txn_id, k)} onComplete={() => flow.complete(s.txn_id)} onFail={() => flow.fail(s.txn_id)} /></div>}
                    <div className="row">
                      <div className="mono" style={{ fontSize: 28, fontWeight: 600, color: s.status === 'AWAITING_RESULT' ? COLORS.amber : COLORS.blue }}><Elapsed start={s.start_ts} end={s.end_ts} now={now} /></div>
                      <span className="muted small">started {fmtDateTime(s.start_ts)}</span>
                      <span className="right row">
                        {s.status === 'IN_PROGRESS'
                          ? <button className="btn sm ghost w-only" onClick={() => flow.voidSwap({ txn_id: s.txn_id, vin: s.vin })}>Void</button>
                          : <button className="btn primary w-only" onClick={() => flow.recordFor(s.txn_id)}>Record result</button>}
                      </span>
                    </div>
                  </div>))}
              </div>)}
          </Card>
          <Card title="Latest completed">
            {!done.length ? <Empty title="Nothing completed yet" /> : (
              <div className="stack" style={{ gap: 6 }}>{done.slice(0, 8).map((s) => (
                <div key={s.txn_id} className="row small" style={{ padding: '4px 0', borderBottom: '1px solid #1b2430' }}>
                  <span className="mono">{s.vin}</span><Badge status={s.status} /><span className="muted right">{fmtSecs(s.duration_sec)} · {fmtDateTime(s.end_ts ?? s.start_ts)}</span>
                </div>))}</div>)}
          </Card>
        </div>
      </div>
      {flow.modals}
    </>
  )
}
