import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { api, type Session, type Swap, type TLEvent, type Vehicle } from '../api'
import { fmtSecs, fmtTime } from '../format'
import { useData, useNow } from '../live'
import { Badge, Card, CooldownRing, COLORS, Elapsed, Empty, ErrorBanner, Loading, Modal, PageHeader, statusLabel } from '../ui'
import { modeBadges, StartForm, StepLine, SwapProgress, useSwapFlow } from '../swapui'
import { FleetDeck } from '../three/Decks'
import { useAuth } from '../auth'
import { featureVin } from '../three/types'
import { DUR, EASE } from '../motion'

interface Mon { vehicles: Vehicle[]; recent: Swap[]; open_sessions: Session[] }

function VehicleCard({ v, now, onStart, onStep, onComplete, onFail, onResult, onVoid }: { v: Vehicle; now: number; onStart: () => void; onStep: (key: string) => void; onComplete: () => void; onFail: () => void; onResult: () => void; onVoid: () => void }) {
  // The server is authoritative; this only lets the card unlock the instant the clock passes cooldown_until.
  const cdLeft = v.cooldown_until ? (Date.parse(v.cooldown_until) - now) / 1000 : 0
  const cooling = v.cooldown_active && cdLeft > 0
  const status = v.status === 'IN_PROGRESS' ? 'IN_PROGRESS' : !cooling && (v.status === 'COOLDOWN' || v.status === 'FAILED') ? 'AVAILABLE' : v.status
  const cur = v.current_swap
  const ls = v.last_swap
  const label = v.awaiting_result ? 'Awaiting result' : statusLabel(status)
  const [open, setOpen] = useState(false)
  return (
    <motion.div layout className={`card vcard s-${status}${v.awaiting_result ? ' awaiting' : ''}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: DUR.slow, ease: EASE }} data-testid={`vcard-${v.vin}`} data-status={status}>
      <div className="row">
        <div><div className="vin">{v.vin}</div>{v.label && <div className="muted small">{v.label}</div>}</div>
        <span className="right"><Badge status={status === 'IN_PROGRESS' && v.awaiting_result ? 'AWAITING_RESULT' : status} label={label} /></span>
      </div>
      {modeBadges(v.display_mode, v.display_type)}

      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={status + v.awaiting_result} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: DUR.base, ease: EASE }} className="stack" style={{ gap: 10 }}>
          {cur && (
            <>
              <div className="row"><div><div className="lbl">{v.awaiting_result ? 'Swap duration (stopped)' : 'Running duration'}</div>
                <div className={`timer ${v.awaiting_result ? 'stopped' : 'running'}`} style={{ color: v.awaiting_result ? COLORS.amber : COLORS.blue }}><Elapsed start={cur.start_ts} end={cur.end_ts} now={now} /></div></div>
                {v.awaiting_result && v.cooldown_until && <div className="right"><CooldownRing until={v.cooldown_until} now={now} /></div>}
              </div>
              {v.awaiting_result
                ? <button className="btn primary block w-only" onClick={onResult}>Record Success / Failed</button>
                : <>
                  <SwapProgress steps={cur.steps} />
                  <div className="w-only"><StepLine swap={cur} onStep={onStep} onComplete={onComplete} onFail={onFail} /></div>
                  <div className="row"><span className="dim small">Current time <b className="mono">{fmtTime(new Date(now).toISOString())}</b></span><button className="btn sm ghost right w-only" onClick={onVoid} title="Void – started by mistake">Void</button></div>
                </>}
            </>
          )}
          {!cur && cooling && v.cooldown_until && (
            <div className="ring-wrap">
              <CooldownRing until={v.cooldown_until} now={now} color={status === 'FAILED' ? COLORS.red : COLORS.amber} />
              <div><div className="lbl">VIN cooldown</div><div className="small">Next swap allowed</div><div className="mono" style={{ fontSize: 15 }}>{fmtTime(v.cooldown_until)}</div></div>
            </div>
          )}
          {!cur && !cooling && v.active && <div className="muted small">Ready for a new swap.</div>}
          {!v.active && <div className="muted small">Vehicle is inactive.</div>}
          {!cur && <button className="btn green block w-only" disabled={!v.active || cooling} onClick={onStart}>{cooling ? '🔒 Locked – cooldown' : '▶ Start swap'}</button>}
        </motion.div>
      </AnimatePresence>

      <div className="vfoot">
        <dl className="kv">
          <dt>Swap start</dt><dd>{fmtTime(cur?.start_ts ?? ls?.start_ts)}</dd>
          <dt>Swap end</dt><dd>{fmtTime(cur ? cur.end_ts : ls?.end_ts)}</dd>
        </dl>
        <div className="vbtns">
          <button type="button" className={`vmore ${open ? 'open' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-controls={`vd-${v.vin}`}>
            VIN details <span className="chev" aria-hidden="true">⌄</span>
          </button>
          <button type="button" className="v3d" onClick={() => featureVin(v.vin)} title="Show this VIN's vehicle on the right of the 3D fleet deck">◈ View in 3D</button>
        </div>
        <AnimatePresence initial={false}>
          {open && (
            <motion.div id={`vd-${v.vin}`} className="vdetail" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: DUR.base, ease: EASE }}>
              <dl className="kv">
                <dt>VIN</dt><dd className="mono">{v.vin}</dd>
                {v.label && <><dt>Label</dt><dd>{v.label}</dd></>}
                <dt>Registered as</dt><dd>{v.vehicle_type === 'FLEET' ? 'Fleet' : 'Retail'} · {v.swap_mode === 'ONLINE' ? 'Online' : 'Offline'}</dd>
                {(cur?.station ?? ls?.station) && <><dt>Station</dt><dd className="mono">{cur?.station ?? ls?.station}</dd></>}
                {!cur && ls && <><dt>Last swap</dt><dd><Badge status={ls.status} nodot /> {fmtSecs(ls.duration_sec)}</dd></>}
                {!cur && ls?.status === 'FAILED' && <><dt>Last failure</dt><dd title={ls.failure_reason ?? ''}>{ls.failure_reason}</dd></>}
                {v.next_swap_allowed_at && v.cooldown_active && <><dt>Next swap allowed</dt><dd>{fmtTime(v.next_swap_allowed_at)}</dd></>}
                <dt>Attempts / failed</dt><dd>{v.attempts} / {v.failures}</dd>
                <dt>Success rate</dt><dd>{v.attempts ? `${((v.successes / v.attempts) * 100).toFixed(0)}%` : '—'}</dd>
              </dl>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.div>
  )
}

export default function Monitor() {
  const now = useNow(250)
  const { data, error, loading, reload } = useData(() => api.get<Mon>('/monitor'), [], { poll: 8000 })
  const feed = useData(() => api.get<{ events: TLEvent[] }>('/timeline', { limit: 40 }), [], { poll: 8000 })
  const flow = useSwapFlow(() => { reload(); feed.reload() })
  const [starting, setStarting] = useState<Vehicle | null>(null)
  const { can } = useAuth()

  // unlock cards promptly when a cooldown elapses (server re-validates on every start anyway)
  const handled = useRef(new Set<string>())
  useEffect(() => {
    data?.vehicles.forEach((v) => {
      if (v.cooldown_active && v.cooldown_until && Date.parse(v.cooldown_until) <= now) {
        const key = v.vin + v.cooldown_until
        if (!handled.current.has(key)) { handled.current.add(key); reload(); feed.reload() }
      }
    })
  }, [now, data, reload, feed])

  const counts = useMemo(() => {
    const c: Record<string, number> = { AVAILABLE: 0, IN_PROGRESS: 0, COOLDOWN: 0, FAILED: 0, INACTIVE: 0 }
    data?.vehicles.forEach((v) => {
      const cooling = v.cooldown_active && v.cooldown_until && Date.parse(v.cooldown_until) > now
      const s = v.status === 'IN_PROGRESS' ? v.status : !cooling && (v.status === 'COOLDOWN' || v.status === 'FAILED') ? 'AVAILABLE' : v.status
      c[s]++
    })
    return c
  }, [data, now])

  return (
    <>
      <PageHeader title="Live swap monitor" sub="Each vehicle runs independently. Timers are driven by server timestamps." actions={<a className="btn w-only" href="#/manual">Manual swap operations</a>} />
      <div className="row" style={{ marginBottom: 14 }}>
        <Badge status="AVAILABLE" label={`${counts.AVAILABLE} available`} /><Badge status="IN_PROGRESS" label={`${counts.IN_PROGRESS} in progress`} />
        <Badge status="COOLDOWN" label={`${counts.COOLDOWN} cooldown`} /><Badge status="FAILED" label={`${counts.FAILED} failed`} /><Badge status="INACTIVE" label={`${counts.INACTIVE} inactive`} />
      </div>
      <ErrorBanner error={error} />
      {!!data?.vehicles.length && <FleetDeck vehicles={data.vehicles} now={now} actions={!can('ENGINEER') ? undefined : {
        step: flow.step, complete: flow.complete, fail: flow.fail, result: flow.recordFor,
        start: (vin) => setStarting(data.vehicles.find((v) => v.vin === vin) ?? null),
      }} />}
      <div className="split">
        <div>
          {loading && !data ? <div className="grid g-cards"><Loading height={260} /><Loading height={260} /></div>
            : !data?.vehicles.length ? <Card><Empty title="No vehicles registered" text="Register vehicles in Vehicle Management, or start a swap with a manual VIN in Manual Swap Operations." /></Card>
              : <div className="grid g-cards">{data.vehicles.map((v) => (
                <VehicleCard key={v.vin} v={v} now={now} onStart={() => setStarting(v)} onStep={(k) => flow.step(v.current_swap!.txn_id, k)} onComplete={() => flow.complete(v.current_swap!.txn_id)} onFail={() => flow.fail(v.current_swap!.txn_id)}
                  onResult={() => flow.recordFor(v.current_swap!.txn_id)} onVoid={() => flow.voidSwap({ txn_id: v.current_swap!.txn_id, vin: v.vin })} />
              ))}</div>}
        </div>
        <Card title="Live transaction feed" actions={<span className="dim small">{feed.data?.events.length ?? 0} latest events</span>}>
          {!feed.data?.events.length ? <Empty title="No activity yet" /> : (
            <div className="tl" style={{ maxHeight: 640, overflowY: 'auto' }}>
              {feed.data.events.map((e, i) => (
                <motion.div key={e.txn_id + e.kind + i} className={`tl-item ${e.tone} ${e.projected ? 'projected' : ''}`} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }}>
                  <div className="row"><b className="small">{e.label}</b><span className="mono dim small right">{e.projected ? '≈ ' : ''}{fmtTime(e.ts)}</span></div>
                  <div className="small"><span className="mono">{e.vin}</span> <span className="muted">· {e.detail}</span></div>
                </motion.div>
              ))}
            </div>
          )}
        </Card>
      </div>
      <Modal open={!!starting} onClose={() => setStarting(null)} title={`Start swap — ${starting?.vin ?? ''}`}>
        {starting && <StartForm vehicles={data?.vehicles ?? []} sessions={data?.open_sessions ?? []} fixedVin={starting.vin} now={now}
          onStarted={() => { setStarting(null); reload(); feed.reload() }} onCancel={() => setStarting(null)} />}
      </Modal>
      {flow.modals}
    </>
  )
}
