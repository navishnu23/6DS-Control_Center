import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api, type Swap, type SwapStatus, type SwapStep, type Vehicle } from '../api'
import { fmtClock, fmtSecs, fmtTime } from '../format'
import { useData, useLive } from '../live'
import { useMotionPref } from '../motion'
import { Stage } from './Stage'
import { hasWebGL } from './support'
import { STATIONS } from '../swapui'
import { FEATURE_EVENT, type CamCtl, type CamView, type EnergyData, type FleetData, type FleetNode, type NodeStatus, type SimCtl, type SimInput, type SimStatus, type SimStep, type StationNode, type StatusKey } from './types'

// Stable loaders: three.js and each scene live in their own lazily loaded chunk.
const loadFleet = () => import('./fleetScene')
const loadEnergy = () => import('./energyScene')

/** Deck tones: swap running is purple in the deck (station indicator + vehicle accent). */
const TONE: Record<string, string> = { AVAILABLE: 'green', IN_PROGRESS: 'purple', AWAITING: 'amber', COOLDOWN: 'amber', FAILED: 'red', INACTIVE: 'grey' }
const TEXT: Record<string, string> = { AVAILABLE: 'Available', IN_PROGRESS: 'Swap running', AWAITING: 'Awaiting result', COOLDOWN: 'Cooldown', FAILED: 'Failed', INACTIVE: 'Inactive' }

/** Same status rule as the vehicle cards: a lapsed cooldown shows as available until the next refresh. */
function nodeStatus(v: Vehicle, now: number): NodeStatus {
  const cooling = v.cooldown_active && !!v.cooldown_until && Date.parse(v.cooldown_until) > now
  if (v.status === 'IN_PROGRESS') return 'IN_PROGRESS'
  if (!cooling && (v.status === 'COOLDOWN' || v.status === 'FAILED')) return 'AVAILABLE'
  return v.status
}
const trimSt = (s: string | null | undefined) => (s ?? '').trim() || null

export function toNode(v: Vehicle, now: number): FleetNode {
  const steps = v.current_swap?.steps ?? []
  const done = (re: RegExp) => steps.filter((s) => s.done && re.test(s.key)).length
  return {
    vin: v.vin, label: v.label, status: nodeStatus(v, now), awaiting: v.awaiting_result,
    mode: v.display_mode, type: v.display_type, bp: v.current_swap?.bp_config ?? v.display_bp,
    stepsDone: steps.filter((s) => s.kind === 'step' && s.done).length, stepsTotal: steps.filter((s) => s.kind === 'step').length,
    bpIn: done(/^BP\d_IN_STATION$/), bpOut: done(/^BP\d_FROM_STATION$/),
    cooldownUntil: v.cooldown_until ? Date.parse(v.cooldown_until) : null,
    station: trimSt(v.current_swap?.station) ?? trimSt(v.last_swap?.station),
    attempts: v.attempts, failures: v.failures,
  }
}

// ---- station → VIN map (GET /api/station-map, derived from swap records)
interface MapVehicle { vin: string; label: string | null; bp: number; mode: 'ONLINE' | 'OFFLINE'; vehicle_type: string; last_status: string; swaps: number; successes: number; failures: number; last_ts: string }
interface MapStation { station: string; vehicles: MapVehicle[]; swaps: number; last_ts: string; last_mode: 'ONLINE' | 'OFFLINE' }

const keyOf = (n: FleetNode): StatusKey => (n.status === 'IN_PROGRESS' && n.awaiting ? 'AWAITING' : n.status)

/** Station status from the live state of the vehicles whose current (or latest) swap is at that station. */
export function toStations(map: MapStation[], nodes: Record<string, FleetNode>, now: number): StationNode[] {
  return map.map((s) => {
    const vins = s.vehicles.map((m) => {
      const n = nodes[m.vin]
      return { vin: m.vin, bp: m.bp, swaps: m.swaps, successes: m.successes, failures: m.failures, here: !!n && n.station === s.station }
    })
    const here = vins.map((v) => nodes[v.vin]).filter((n): n is FleetNode => !!n && n.station === s.station)
    const running = here.filter((n) => n.status === 'IN_PROGRESS')
    const cooling = here.filter((n) => n.status !== 'IN_PROGRESS' && !!n.cooldownUntil && n.cooldownUntil > now)
    const all = vins.map((v) => nodes[v.vin]).filter((n): n is FleetNode => !!n)
    let status: StatusKey = 'AVAILABLE'
    if (running.some((n) => !n.awaiting)) status = 'IN_PROGRESS'
    else if (running.length) status = 'AWAITING'
    else if (cooling.some((n) => n.status === 'FAILED')) status = 'FAILED'
    else if (cooling.length) status = 'COOLDOWN'
    else if (all.length && all.every((n) => n.status === 'INACTIVE')) status = 'INACTIVE'
    const online = running.length ? running.some((n) => n.mode === 'ONLINE') : s.last_mode === 'ONLINE'
    const cd = cooling.map((n) => n.cooldownUntil!).sort((a, b) => b - a)[0] ?? null
    return { id: s.station, status, online, vins, running: running.length, cooldownUntil: cd, swaps: s.swaps }
  })
}

/** Scroll to the vehicle's card, spotlight it and open its VIN details (the existing click-to-card navigation). */
function openCard(vin: string, reduce: boolean) {
  const el = document.querySelector(`[data-testid="vcard-${vin}"]`)
  if (!el) return
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' })
  el.classList.remove('spotlight'); void (el as HTMLElement).offsetWidth; el.classList.add('spotlight')
  setTimeout(() => el.classList.remove('spotlight'), 1800)
  el.querySelector<HTMLButtonElement>('.vmore[aria-expanded="false"]')?.click()
}

function Packs({ n, node, here }: { n: number; node?: FleetNode; here: boolean }) {
  const run = here && node?.status === 'IN_PROGRESS'
  return (
    <span className="bp-icons" title={`${n} battery pack${n > 1 ? 's' : ''}`}>
      {Array.from({ length: n }, (_, i) => <i key={i} className={run && i < (node?.bpOut ?? 0) ? 'back' : run && i < (node?.bpIn ?? 0) ? 'out' : ''} />)}
    </span>
  )
}

function vinState(n: FleetNode | undefined, here: boolean, station: string, now: number) {
  if (!n) return { tone: 'grey', text: 'Not registered' }
  const k = keyOf(n)
  const rem = n.cooldownUntil ? Math.max(0, (n.cooldownUntil - now) / 1000) : 0
  let text = TEXT[k]
  if (n.status === 'IN_PROGRESS' && !n.awaiting) text += ` · step ${n.stepsDone}/${n.stepsTotal}`
  if (rem > 0 && n.status !== 'IN_PROGRESS') text += ` · ${fmtClock(rem)}`
  if (!here && n.station && n.station !== station && (n.status === 'IN_PROGRESS' || rem > 0)) text += ` · at ${n.station}`
  return { tone: TONE[k], text }
}

/** Side panel: all stations, or the selected station with its mapped VINs. Works with and without 3D. */
function StationPanel({ stations, nodes, unassigned, sel, wanted, now, onStation, onVin, onBack, reduce, activity }: {
  stations: StationNode[]; nodes: Record<string, FleetNode>; unassigned: FleetNode[]; sel: { station: string | null; vin: string | null }; wanted: string | null; now: number
  onStation: (id: string) => void; onVin: (vin: string) => void; onBack: () => void; reduce: boolean; activity?: ReactNode
}) {
  const st = sel.station ? stations.find((s) => s.id === sel.station) : null
  if (!st && wanted) {
    // picked in the dropdown, but no swap has been recorded at this station yet
    return (
      <div className="st-panel" aria-label={`Station ${wanted}`}>
        <div className="sp-head">
          <button type="button" className="btn sm ghost" onClick={onBack} title="Back to the complete fleet view (Esc)">← All stations</button>
        </div>
        <div className="sp-title"><span className="eyebrow">Station</span><b className="mono">{wanted}</b>
          <span className="dim small">No VINs mapped yet — choose {wanted} when starting a swap and its vehicles appear here.</span></div>
      </div>
    )
  }
  if (!st) {
    return (
      <div className="st-panel" aria-label="Stations">
        <div className="sp-head"><span className="eyebrow">Stations</span><span className="dim small">{stations.length} recorded</span></div>
        <div className="sp-list">
          {stations.map((s) => (
            <button key={s.id} type="button" className={`sp-item t-${TONE[s.status]}`} onClick={() => onStation(s.id)}>
              <i className="glow-dot" />
              <span className="sp-main"><b className="mono">{s.id}</b><span className="dim small">{TEXT[s.status]}{s.running ? ` · ${s.running} running` : ''} · {!s.swaps ? 'No swaps yet' : s.online ? 'Online' : 'Offline'}</span></span>
              <span className="sp-n mono">{s.vins.length}<small> VIN{s.vins.length === 1 ? '' : 's'}</small></span>
            </button>
          ))}
        </div>
        {!!unassigned.length && (
          <div className="sp-unassigned">
            <div className="dim small">No station recorded yet ({unassigned.length})</div>
            <div className="sp-chips">{unassigned.map((n) => <button key={n.vin} type="button" className="chip mono" onClick={() => openCard(n.vin, reduce)} title={`${n.vin} · open card`}>…{n.vin.slice(-6)}</button>)}</div>
          </div>
        )}
        {sel.vin && activity}
      </div>
    )
  }
  return (
    <div className="st-panel" aria-label={`Station ${st.id}`}>
      <div className="sp-head">
        <button type="button" className="btn sm ghost" onClick={onBack} title="Back to the complete fleet view (Esc)">← All stations</button>
        <span className={`badge t-${TONE[st.status]} sp-badge`}>{TEXT[st.status]}</span>
      </div>
      <div className="sp-title"><span className="eyebrow">Station</span><b className="mono">{st.id}</b>
        <span className="dim small">{!st.swaps ? 'No swaps yet' : st.online ? 'Online' : 'Offline'} · {st.vins.length} VIN{st.vins.length === 1 ? '' : 's'} mapped · {st.swaps} swaps recorded
          {st.cooldownUntil && st.cooldownUntil > now && !st.running ? ` · cooldown ${fmtClock((st.cooldownUntil - now) / 1000)}` : ''}</span></div>
      {sel.vin && st.vins.some((m) => m.vin === sel.vin) && activity}
      <div className="sp-list">
        {st.vins.map((m) => {
          const n = nodes[m.vin]
          const s = vinState(n, m.here, st.id, now)
          const on = sel.vin === m.vin
          return (
            <div key={m.vin} className={`sp-vin t-${s.tone} ${on ? 'on' : ''}`}>
              <button type="button" className="sp-vbtn" onClick={() => onVin(m.vin)} aria-pressed={on}>
                <i className="glow-dot" />
                <span className="sp-main"><b className="mono">{m.vin}</b>{n?.label && <span className="small">{n.label}</span>}<span className="dim small">{s.text}</span></span>
                <Packs n={m.bp} node={n} here={m.here} />
              </button>
              {on && (
                <div className="sp-more">
                  <span className="dim small">{m.swaps} swaps here · {m.successes} ok · {m.failures} failed</span>
                  <button type="button" className="btn sm" onClick={() => openCard(m.vin, reduce)}>Open card ↓</button>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

const BACKEND_TEXT: Record<SimInput['status'], string> = {
  IN_PROGRESS: 'Swap running', AWAITING_RESULT: 'Ended · awaiting result', SUCCESS: 'Success (recorded)', FAILED: 'Failed (recorded)', VOIDED: 'Voided',
}
const BACKEND_TONE: Record<SimInput['status'], string> = { IN_PROGRESS: 'purple', AWAITING_RESULT: 'amber', SUCCESS: 'green', FAILED: 'red', VOIDED: 'grey' }
const tsText = (ts: string | null) => (ts ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '')

/** Real swap actions from the Live Swap Monitor (same endpoints as the vehicle cards: the server stamps the time and enforces the order). */
export interface DeckActions {
  step: (txn: string, key: string) => void; complete: (txn: string) => void; fail: (txn: string) => void
  result: (txn: string) => void; start: (vin: string) => void
}
interface ActSwap {
  txn_id: string; start_ts: string; end_ts: string | null; duration_sec: number | null; status: SwapStatus; bp_config: number
  station: string | null; steps?: SwapStep[]; next_step?: string | null; steps_ready_to_complete?: boolean; failure_reason?: string | null
}

/**
 * Live swap activity for the selected VIN, in the deck's right panel: every recorded backend event with its time,
 * and — while the swap runs — the same step buttons as the vehicle card. Finished steps are green, the next step is
 * cyan, a failure is red. Nothing is simulated: rows only turn green when the server has stamped them.
 */
function SwapActivity({ v, swap, now, actions }: { v: Vehicle; swap: ActSwap | null; now: number; actions?: DeckActions }) {
  const cooling = !!v.cooldown_until && Date.parse(v.cooldown_until) > now
  const startBtn = actions && !swap?.status.match(/IN_PROGRESS|AWAITING_RESULT/) && (
    <button type="button" className="btn green sm block w-only" disabled={!v.active || cooling} onClick={() => actions.start(v.vin)}>
      {cooling ? `🔒 Cooldown · ${fmtClock((Date.parse(v.cooldown_until!) - now) / 1000)}` : !v.active ? 'Vehicle inactive' : '▶ Start swap'}</button>)
  if (!swap) return (
    <section className="sa t-cyan" aria-label={`Live swap activity ${v.vin}`} data-testid={`activity-${v.vin}`}>
      <div className="sa-head"><span className="eyebrow">Live swap activity</span></div>
      <div className="dim small">No swap recorded for this VIN yet.</div>{startBtn}
    </section>
  )
  const running = swap.status === 'IN_PROGRESS', awaiting = swap.status === 'AWAITING_RESULT'
  const steps = swap.steps ?? []
  const mids = steps.filter((s) => s.kind === 'step')
  const comp = steps.find((s) => s.kind === 'complete'), failS = steps.find((s) => s.kind === 'fail')
  const dur = swap.end_ts ? (swap.duration_sec ?? (Date.parse(swap.end_ts) - Date.parse(swap.start_ts)) / 1000) : Math.max(0, (now - Date.parse(swap.start_ts)) / 1000)
  const can = !!actions && running
  const tone = BACKEND_TONE[swap.status]
  const row = (key: string, cls: string, mark: ReactNode, label: ReactNode, time: ReactNode, onClick?: () => void, disabled?: boolean) => (
    <li key={key} className={`sa-row ${cls}`}>
      {onClick
        ? <button type="button" className="sa-btn w-only" onClick={onClick} disabled={disabled} data-step={key}><i className="sa-dot">{mark}</i><span className="sa-l">{label}</span><span className="sa-t mono">{time}</span></button>
        : <div className="sa-btn"><i className="sa-dot">{mark}</i><span className="sa-l">{label}</span><span className="sa-t mono">{time}</span></div>}
    </li>
  )
  return (
    <section className={`sa t-${tone}`} aria-label={`Live swap activity ${v.vin}`} data-testid={`activity-${v.vin}`}>
      <div className="sa-head"><span className="eyebrow">Live swap activity</span><span className={`badge t-${tone} sp-badge`}>{BACKEND_TEXT[swap.status]}</span></div>
      <dl className="sa-meta">
        <div><dt>VIN</dt><dd className="mono">{v.vin}</dd></div>
        <div><dt>Station</dt><dd className="mono">{swap.station ?? '—'}</dd></div>
        <div><dt>Packs</dt><dd className="mono">{swap.bp_config} BP</dd></div>
        <div><dt>{swap.end_ts ? 'Total duration' : 'Running'}</dt><dd className={`mono ${running ? 'sa-live' : ''}`}>{fmtClock(dur)}</dd></div>
      </dl>
      <ol className="sa-tl" aria-label="Recorded swap events">
        {row('START', 'done', '✓', 'Swap initiated', fmtTime(swap.start_ts))}
        {mids.map((s, i) => {
          const next = running && swap.next_step === s.key
          const cls = s.done ? 'done' : next ? 'next' : running ? 'wait' : 'skip'
          const time = s.done ? <>{fmtTime(s.ts)}{s.since_prev_sec !== null && <small> +{fmtSecs(s.since_prev_sec)}</small>}</> : next ? (can ? 'tap when done' : 'next') : running ? 'waiting' : 'not reached'
          return row(s.key, cls, s.done ? '✓' : String(i + 1), s.label, time, can && next ? () => actions!.step(swap.txn_id, s.key) : undefined)
        })}
        {swap.end_ts && row('END', awaiting ? 'next amber' : 'done', awaiting ? '⏱' : '✓', 'Swap ended · timer stopped', fmtTime(swap.end_ts))}
        {swap.status === 'SUCCESS' && row('OK', 'done', '✓', 'Swap completed', fmtTime(comp?.ts ?? swap.end_ts))}
        {swap.status === 'FAILED' && row('FAIL', 'fail', '✕', <>Swap failed{swap.failure_reason && <small className="sa-why">{swap.failure_reason}</small>}</>, fmtTime(failS?.ts ?? swap.end_ts))}
        {swap.status === 'VOIDED' && row('VOID', 'skip', '–', 'Swap voided', '')}
        {swap.end_ts && swap.status !== 'VOIDED' && (() => {
          // 15-minute VIN lock after every attempt (success or failure). The server enforces it; this only shows it.
          const until = cooling ? Date.parse(v.cooldown_until!) : Date.parse(swap.end_ts) + 900_000
          const left = Math.max(0, (until - now) / 1000)
          return left > 0
            ? row('COOLDOWN', 'next amber', '⏱', <>15-min cooldown · next swap {fmtTime(new Date(until).toISOString())}
                <span className="sa-cd" aria-hidden="true"><i style={{ width: `${(left / 900) * 100}%` }} /></span></>,
                <span data-testid="cooldown-left">{fmtClock(left)} left</span>)
            : row('COOLDOWN', 'done', '✓', 'Cooldown over · swap allowed', fmtTime(new Date(until).toISOString()))
        })()}
        {awaiting && row('RESULT', 'next amber', '?', 'Record Success / Failed', 'awaiting result', actions ? () => actions.result(swap.txn_id) : undefined)}
        {running && row('SWAP_COMPLETED', 'final ok', '✓', 'Swap completed', swap.steps_ready_to_complete ? 'stops timer · success' : 'after all steps',
          can ? () => actions!.complete(swap.txn_id) : undefined, !swap.steps_ready_to_complete)}
        {running && row('SWAP_FAILED', 'final bad', '✕', 'Swap failed', 'stops timer · details required', can ? () => actions!.fail(swap.txn_id) : undefined)}
      </ol>
      {!running && !awaiting && <div className="dim small">Last recorded swap · {fmtTime(swap.start_ts)}</div>}
      {startBtn}
    </section>
  )
}

/**
 * Swap simulation panel: what the 3D operator is showing, the real backend state it follows, and visual-only
 * controls. None of these buttons can start, pause or change a real swap — they only steer the animation.
 */
function SimPanel({ sim, status, ctl, setCtl, connected, has3d, selStation, onGo, canGo }: {
  sim: SimInput; status: SimStatus | null; ctl: SimCtl; setCtl: (f: (c: SimCtl) => SimCtl) => void
  connected: boolean; has3d: boolean; selStation: string | null; onGo: () => void; canGo: boolean
}) {
  const steps = sim.steps.filter((s) => s.kind !== 'fail' && (s.kind !== 'complete' || s.done || sim.status === 'IN_PROGRESS' || sim.status === 'AWAITING_RESULT'))
  const last = [...sim.steps].filter((s) => s.done).sort((a, b) => (a.ts ?? '').localeCompare(b.ts ?? '')).pop() ?? null
  const failedStep = sim.steps.find((s) => s.kind === 'fail' && s.done)
  const here = selStation === sim.station
  const shown = has3d && here && status && status.txn === sim.txn
  const nextIdx = steps.findIndex((s) => !s.done)
  const sync = !connected ? 'Live link offline — reconnecting; the operator holds at the last recorded step'
    : !has3d ? '3D is off — backend steps listed below' : !here ? `Shown when station ${sim.station} is selected` : shown ? status!.sync : 'Loading…'
  return (
    <section className={`sim-panel t-${shown ? status!.tone : BACKEND_TONE[sim.status]}`} aria-label="Swap simulation">
      <div className="sim-head">
        <div>
          <div className="eyebrow">Operator simulation · follows recorded backend events</div>
          <div className="sim-step">{shown ? status!.step : last ? `Last event · ${last.label}` : 'Swap started — no step recorded yet'}</div>
          <div className="dim small">{shown ? status!.detail : sim.status === 'FAILED' ? `Failed${sim.failure ? ` · ${sim.failure}` : ''}` : ''}</div>
        </div>
        <div className="sim-ctl" role="group" aria-label="Animation controls (visual only)">
          <button type="button" className={`btn sm ${!ctl.paused ? 'on' : 'ghost'}`} title="Jump to the latest recorded step and keep playing live"
            onClick={() => setCtl((c) => ({ ...c, paused: false, liveNonce: c.liveNonce + 1 }))}>● Live</button>
          <button type="button" className="btn sm ghost" disabled={ctl.paused} onClick={() => setCtl((c) => ({ ...c, paused: true }))}>Pause</button>
          <button type="button" className="btn sm ghost" disabled={!ctl.paused} onClick={() => setCtl((c) => ({ ...c, paused: false }))}>Resume</button>
          <button type="button" className={`btn sm ${ctl.follow ? 'on' : 'ghost'}`} aria-pressed={ctl.follow} title="Camera follows the operator and each step's focus"
            onClick={() => setCtl((c) => ({ ...c, follow: !c.follow }))}>Camera focus</button>
          <button type="button" className="btn sm ghost" title="Back to the default view (drag in the scene to orbit)"
            onClick={() => setCtl((c) => ({ ...c, follow: true, resetNonce: c.resetNonce + 1 }))}>Reset camera</button>
        </div>
      </div>
      {!here && (
        <div className="sim-note small">This swap is at station <b className="mono">{sim.station}</b>.
          {canGo ? <> <button type="button" className="btn sm" onClick={onGo}>Show it at {sim.station}</button></> : ' That station is not on the deck yet.'}</div>
      )}
      <dl className="sim-grid">
        <div><dt>VIN</dt><dd className="mono">{sim.vin}</dd></div>
        <div><dt>Station</dt><dd className="mono">{sim.station}</dd></div>
        <div><dt>Backend status</dt><dd className={`t-${BACKEND_TONE[sim.status]}`}><i className="glow-dot" /> {BACKEND_TEXT[sim.status]}</dd></div>
        <div><dt>Last event</dt><dd>{last ? <>{last.label} <span className="dim mono small">{tsText(last.ts)}</span></> : <span className="dim">none yet</span>}</dd></div>
        <div className="wide"><dt>Sync</dt><dd>{ctl.paused && connected ? 'Paused (visual only) — the real swap continues; Resume or Live to catch up' : sync}</dd></div>
      </dl>
      <ol className="sim-steps" aria-label="Recorded steps">
        {steps.map((s, i) => (
          <li key={s.key} className={s.done ? 'done' : i === nextIdx && !failedStep && sim.status === 'IN_PROGRESS' ? 'next' : ''} title={s.done ? `${s.label} · ${tsText(s.ts)}` : s.label}>
            <span className="mono">{String(i + 1).padStart(2, '0')}</span>{s.label}
          </li>
        ))}
        {failedStep && <li className="fail" title={tsText(failedStep.ts)}><span className="mono">✕</span>{failedStep.label}</li>}
      </ol>
      <div className="dim small sim-foot">Animated by the recorded steps only. The backend has no separate “battery removed”, “installed” or “TOTP verified” events,
        so removal is shown with “placed in station”, installation with “received from station”, and TOTP as received — never as verified.</div>
    </section>
  )
}

const VIEWS: { v: CamView; label: string; title: string }[] = [
  { v: 'auto', label: 'Auto', title: 'Follows the selection (default)' },
  { v: 'front', label: 'Front', title: 'Front view' }, { v: 'rear', label: 'Rear', title: 'Rear view' },
  { v: 'left', label: 'Left', title: 'Left side view' }, { v: 'right', label: 'Right', title: 'Right side view' },
  { v: 'top', label: 'Top', title: 'Top view' }, { v: 'iso', label: 'Iso', title: 'Isometric view' },
]
/** Camera toolbar over the 3D view. Every view is auto-fitted to the subject (swap bay, selected vehicle, station or deck). */
/** True while the viewport matches the media query (used for the dedicated phone layout of the deck). */
function useMedia(q: string) {
  const [m, setM] = useState(() => window.matchMedia(q).matches)
  useEffect(() => {
    const mq = window.matchMedia(q), h = () => setM(mq.matches)
    mq.addEventListener('change', h); h()
    return () => mq.removeEventListener('change', h)
  }, [q])
  return m
}

function CamBar({ cam, setCam, compact }: { cam: CamCtl; setCam: (f: (c: CamCtl) => CamCtl) => void; compact?: boolean }) {
  const pick = (v: CamView) => setCam((c) => ({ ...c, view: v, nonce: c.nonce + 1 }))
  return (
    <div className={`cam-bar ${compact ? 'compact' : ''}`} role="toolbar" aria-label="Camera">
      {compact ? (
        <div className="cam-group" role="group" aria-label="Camera view">
          <select className="cam-select" aria-label="Camera view" value={cam.view} onChange={(e) => pick(e.target.value as CamView)}>
            {VIEWS.map((x) => <option key={x.v} value={x.v}>{x.v === 'auto' ? 'Auto view' : `${x.label} view`}</option>)}
          </select>
        </div>
      ) : (
        <div className="cam-group" role="group" aria-label="Camera view">
          {VIEWS.map((x) => (
            <button key={x.v} type="button" className={`cam-btn ${cam.view === x.v ? 'on' : ''}`} aria-pressed={cam.view === x.v} title={x.title} onClick={() => pick(x.v)}>{x.label}</button>
          ))}
        </div>
      )}
      <div className="cam-group" role="group" aria-label="Zoom">
        <button type="button" className="cam-btn" title="Zoom out" aria-label="Zoom out" onClick={() => setCam((c) => ({ ...c, zoomOut: c.zoomOut + 1 }))}>−</button>
        <button type="button" className="cam-btn" title="Zoom in" aria-label="Zoom in" onClick={() => setCam((c) => ({ ...c, zoomIn: c.zoomIn + 1 }))}>+</button>
        <button type="button" className="cam-btn" title="Fit the subject in view (clears zoom, pan and orbit)" onClick={() => setCam((c) => ({ ...c, nonce: c.nonce + 1 }))}>Fit</button>
        <button type="button" className="cam-btn" title="Back to the automatic view" onClick={() => pick('auto')}>Reset</button>
      </div>
      <span className="cam-hint">{compact ? '1 finger: rotate · 2 fingers: pinch to zoom, drag to move' : 'Drag: orbit · Right/Shift-drag: pan · Click, then wheel: zoom'}</span>
    </div>
  )
}

/** Static 2D deck: shown without WebGL, or when 3D is switched off. Same information, no motion. */
function FleetFallback({ stations, nodes, sel, onStation, onVin }: {
  stations: StationNode[]; nodes: Record<string, FleetNode>; sel: { station: string | null; vin: string | null }
  onStation: (id: string) => void; onVin: (vin: string) => void
}) {
  const st = sel.station ? stations.find((s) => s.id === sel.station) : null
  if (!st) return (
    <div className="deck2d">
      {stations.map((s) => (
        <button type="button" key={s.id} className={`node2d t-${TONE[s.status]}`} onClick={() => onStation(s.id)} title={`Station ${s.id} · ${TEXT[s.status]}`}>
          <span className="n-head"><i className="n-dot" /><span className="mono">{s.id}</span>{s.online && <i className="n-beacon" title="Online" />}</span>
          <span className="n-state">SWAPX · {TEXT[s.status]}</span>
          <span className="n-st mono">{s.vins.length} VIN{s.vins.length === 1 ? '' : 's'} mapped</span>
        </button>
      ))}
    </div>
  )
  return (
    <div className="deck2d">
      {st.vins.map((m) => {
        const n = nodes[m.vin]
        const k = n ? keyOf(n) : 'INACTIVE'
        return (
          <button type="button" key={m.vin} className={`node2d t-${TONE[k]} ${sel.vin === m.vin ? 'on' : ''}`} onClick={() => onVin(m.vin)} title={m.vin}>
            <span className="n-head"><i className="n-dot" /><span className="mono">…{m.vin.slice(-6)}</span></span>
            <span className="n-state">{TEXT[k]}</span>
            <span className="n-packs">{Array.from({ length: m.bp }, (_, i) => <i key={i} className={n?.status === 'IN_PROGRESS' && m.here ? (i < n.bpOut ? 'back' : i < n.bpIn ? 'out' : '') : ''} />)}</span>
          </button>
        )
      })}
    </div>
  )
}

export function FleetDeck({ vehicles, now, actions }: { vehicles: Vehicle[]; now: number; actions?: DeckActions }) {
  const { reduce } = useMotionPref()
  const phone = useMedia('(max-width: 760px)')
  const [sel, setSel] = useState<{ station: string | null; vin: string | null }>({ station: null, vin: null })
  const map = useData(() => api.get<{ stations: MapStation[] }>('/station-map'), [], { poll: 20000 })
  const sec = Math.floor(now / 1000)
  // rebuild scene data when inputs change (and once a second for lapsed cooldowns), not on every 250 ms tick
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const nodes = useMemo(() => Object.fromEntries(vehicles.map((v) => [v.vin, toNode(v, now)])), [vehicles, sec])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stations = useMemo(() => toStations(map.data?.stations ?? [], nodes, now), [map.data, nodes])
  const mapped = useMemo(() => new Set(stations.flatMap((s) => s.vins.map((v) => v.vin))), [stations])
  const unassigned = Object.values(nodes).filter((n) => !mapped.has(n.vin))
  // a station that has no swap records yet cannot be shown in 3D; a VIN is featured whenever it is a real vehicle
  const selStation = sel.station && stations.some((s) => s.id === sel.station) ? sel.station : null
  const selVin = sel.vin && nodes[sel.vin] ? sel.vin : null

  // ---- swap simulation input: the featured VIN's running swap, or its just-finished one while its cooldown runs
  const { connected } = useLive()
  const { three } = useMotionPref()
  const has3d = three && hasWebGL()
  const [ctl, setCtl] = useState<SimCtl>({ paused: false, follow: true, resetNonce: 0, liveNonce: 0 })
  const [cam, setCam] = useState<CamCtl>({ view: 'auto', nonce: 0, zoomIn: 0, zoomOut: 0 })
  // the simulation panel's "Reset camera" also returns the camera toolbar to the automatic view
  useEffect(() => { if (ctl.resetNonce) setCam((x) => ({ ...x, view: 'auto', nonce: x.nonce + 1 })) }, [ctl.resetNonce])
  const [simStatus, setSimStatus] = useState<SimStatus | null>(null)
  const known = useRef(new Map<string, SimStep[]>())
  const [finished, setFinished] = useState<Record<string, Swap>>({})
  const fvRaw = selVin ? vehicles.find((v) => v.vin === selVin) : undefined
  const cur = fvRaw?.current_swap ?? null
  if (cur?.steps) known.current.set(cur.txn_id, cur.steps)
  const cooling = !!fvRaw?.cooldown_until && Date.parse(fvRaw.cooldown_until) > now
  const lastTxn = !cur && cooling && fvRaw?.last_swap ? fvRaw.last_swap.txn_id : null
  // the selected VIN's last finished swap (for the activity panel, cooling or not)
  const recTxn = !cur && fvRaw?.last_swap ? fvRaw.last_swap.txn_id : null
  useEffect(() => {
    // after a refresh the finished swap's steps are not in memory: read the recorded swap once
    if (!recTxn || finished[recTxn]) return
    let alive = true
    api.get<Swap>(`/swaps/${recTxn}`).then((s) => { if (alive) setFinished((f) => ({ ...f, [recTxn]: s })) }).catch(() => {})
    return () => { alive = false }
  }, [recTxn, finished])
  const sim: SimInput | null = useMemo(() => {
    if (!fvRaw) return null
    if (cur) {
      const station = trimSt(cur.station)
      if (!station || !cur.steps) return null
      return { vin: fvRaw.vin, txn: cur.txn_id, station, bp: cur.bp_config, status: cur.status, steps: cur.steps, failure: null }
    }
    const ls = fvRaw.last_swap
    if (!ls || !lastTxn) return null
    const station = trimSt(ls.station)
    const rec = finished[ls.txn_id]
    let steps: SimStep[] | undefined = rec?.steps
    if (!steps) {
      // seen running in this session: close it with the recorded result (the backend stamps it together with the result)
      const k = known.current.get(ls.txn_id)
      if (k) steps = k.map((s) => ((s.kind === 'complete' && ls.status === 'SUCCESS') || (s.kind === 'fail' && ls.status === 'FAILED') ? { ...s, done: true, ts: s.ts ?? ls.end_ts } : s))
    }
    if (!station || !steps) return null
    return { vin: fvRaw.vin, txn: ls.txn_id, station, bp: ls.bp_config, status: ls.status, steps, failure: ls.failure_reason }
  }, [fvRaw, cur, lastTxn, finished])
  const simStatusShown = simStatus && sim && simStatus.txn === sim.txn ? simStatus : null
  const actSwap: ActSwap | null = !fvRaw ? null : cur ? cur
    : recTxn ? (finished[recTxn] ?? { ...fvRaw.last_swap!, steps: sim?.txn === recTxn ? sim.steps : undefined }) : null
  const activity = fvRaw ? <SwapActivity v={fvRaw} swap={actSwap} now={now} actions={actions} /> : null

  const data: FleetData = useMemo(() => ({ stations, vehicles: nodes, selStation, selVin, sim, simCtl: ctl, cam }), [stations, nodes, selStation, selVin, sim, ctl, cam])
  const deckRef = useRef<HTMLElement>(null)

  const back = () => setSel((s) => (s.vin ? { ...s, vin: null } : { station: null, vin: null }))
  useEffect(() => {
    if (!sel.station && !sel.vin) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.modal')) back() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sel.station, sel.vin])
  // a vehicle card's "View in 3D": feature that VIN, at the station its swaps map it to
  const lookup = useRef({ stations, nodes }); lookup.current = { stations, nodes }
  useEffect(() => {
    const on = (e: Event) => {
      const vin = (e as CustomEvent<string>).detail
      const { stations: sts, nodes: ns } = lookup.current
      const own = ns[vin]?.station
      const station = (own && sts.some((s) => s.id === own) ? own : sts.find((s) => s.vins.some((v) => v.vin === vin))?.id) ?? null
      setSel({ station, vin })
      deckRef.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
    }
    window.addEventListener(FEATURE_EVENT, on)
    return () => window.removeEventListener(FEATURE_EVENT, on)
  }, [reduce])
  const onStation = (id: string) => setSel({ station: id, vin: null })
  const onVin = (vin: string) => setSel((s) => ({ ...s, vin: s.vin === vin ? null : vin }))
  const pick = (id: string | null) => {
    if (!id) return
    if (id.startsWith('st:')) onStation(id.slice(3))
    else if (id.startsWith('v:')) setSel((s) => ({ ...s, vin: id.slice(2) }))
    else if (id.startsWith('f:')) openCard(id.slice(2), reduce)
  }

  const counts = stations.reduce((c, s) => { c[s.status] = (c[s.status] ?? 0) + 1; return c }, {} as Record<string, number>)
  const st = selStation ? stations.find((s) => s.id === selStation) : null
  const dropdown = sel.station && (STATIONS as readonly string[]).includes(sel.station) ? sel.station : ''
  return (
    <section ref={deckRef} className="card deck" aria-label="Fleet operations deck">
      <div className="deck-head">
        <div><div className="eyebrow">Fleet operations deck · SWAPX stations</div>
          <div className="deck-title">{sim && selVin && sim.station === selStation
            ? <>Swap of <b className="mono">{selVin}</b> at station <b className="mono">{sim.station}</b> — operator follows the recorded steps</>
            : selVin
            ? <>Selected vehicle <b className="mono">{selVin}</b> — shown on the right{st ? <> · station <b className="mono">{st.id}</b></> : null}</>
            : st ? <>Station <b className="mono">{st.id}</b> — select a VIN to bring its vehicle up on the right</>
              : 'Every station, live — hover for detail, pick a station to explore its VINs'}</div></div>
        <label className="deck-st">
          <span className="eyebrow">Station</span>
          <select className={`st-select ${dropdown ? 'chosen' : ''}`} aria-label="Deck station" value={dropdown}
            onChange={(e) => setSel(e.target.value ? { station: e.target.value, vin: null } : { station: null, vin: null })}>
            <option value="">Select Station</option>{STATIONS.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
      </div>
      <div className="deck-legend deck-legend-row">
        {(['IN_PROGRESS', 'AWAITING', 'COOLDOWN', 'FAILED', 'AVAILABLE', 'INACTIVE'] as const).map((k) => (
          <span key={k} className={`lg t-${TONE[k]}`}><i />{TEXT[k]} <b className="mono">{counts[k] ?? 0}</b></span>
        ))}
      </div>
      <div className={`deck-body ${selVin ? 'has-act' : ''}`}>
        {stations.length || selVin ? (
          <div className="deck-view">
          {has3d && <CamBar cam={cam} setCam={setCam} compact={phone} />}
          <Stage load={loadFleet} data={data} height={phone ? 'clamp(300px, 58vh, 460px)' : sim && sim.station === selStation ? 'clamp(320px, 38vw, 480px)' : 'clamp(280px, 32vw, 400px)'} onSelect={pick} focusId={selVin ?? selStation}
            onStatus={(x) => setSimStatus(x as SimStatus | null)}
            label={selVin ? `3D fleet deck with vehicle ${selVin} featured on the right` : st ? `3D view of station ${st.id} with ${st.vins.length} mapped vehicles` : `3D fleet deck: ${stations.length} SWAPX stations, ${counts.IN_PROGRESS ?? 0} with a swap running`}
            fallback={<FleetFallback stations={stations} nodes={nodes} sel={{ station: selStation, vin: selVin }} onStation={onStation} onVin={onVin} />} />
          </div>
        ) : (
          <div className="deck-empty">{map.data ? 'No station IDs recorded yet — pick the station when starting a swap and it appears here as a SWAPX station.' : 'Loading stations…'}</div>
        )}
        <StationPanel stations={stations} nodes={nodes} unassigned={unassigned} sel={{ station: selStation, vin: selVin }} wanted={sel.station} now={now}
          onStation={onStation} onVin={onVin} onBack={back} reduce={reduce} activity={activity} />
      </div>
      {sim && (() => {
        const panel = <SimPanel sim={sim} status={simStatusShown} ctl={ctl} setCtl={setCtl} connected={connected} has3d={has3d} selStation={selStation}
          canGo={stations.some((s) => s.id === sim.station)} onGo={() => setSel({ station: sim.station, vin: sim.vin })} />
        // phones: the long simulation read-out folds away under the timeline (expandable activity details)
        return phone ? <details className="m-details"><summary>Swap simulation details</summary>{panel}</details> : panel
      })()}
      {selVin && !sim && (
        <div className="sim-note small dim">No swap running for this VIN — the operator appears in the bay when a swap starts at its station.</div>
      )}
      {phone ? <details className="m-details m-legend"><summary>What the colours mean</summary><DeckFoot /></details> : <DeckFoot />}
    </section>
  )
}

function DeckFoot() {
  return (
      <div className="deck-foot">
        <span><i className="k-beacon" />Beacon = live status · offline stations are dimmed, no beacon</span>
        <span><i className="k-arc" />Platform ring = cooldown remaining (900 s)</span>
        <span><i className="k-flow" />Purple beacon / platform = swap running</span>
        <span><i className="k-pack" />Battery packs: at the station / faded = placed in station · glowing = received back</span>
        <span><i className="k-bay" />Yellow lines = vehicle bay</span>
      </div>
  )
}

// ------------------------------------------------------------------ overview

function EnergyFallback({ d }: { d: EnergyData }) {
  const total = d.success + d.failed
  const ok = total ? d.success / total : 0
  const R = 46, C = 2 * Math.PI * R
  const bpTot = d.bp[0] + d.bp[1] + d.bp[2]
  return (
    <div className="energy2d">
      <svg viewBox="0 0 120 120" width="150" height="150" aria-hidden="true">
        <circle cx="60" cy="60" r={R} fill="none" stroke="var(--panel3)" strokeWidth="8" />
        {total > 0 && <circle cx="60" cy="60" r={R} fill="none" stroke="var(--red)" strokeWidth="8" />}
        {total > 0 && <circle cx="60" cy="60" r={R} fill="none" stroke="var(--green)" strokeWidth="8" strokeDasharray={`${C * ok} ${C}`} transform="rotate(-90 60 60)" strokeLinecap="round" />}
        <text x="60" y="64" textAnchor="middle" className="e-rate">{d.rate === null ? '—' : `${d.rate.toFixed(1)}%`}</text>
      </svg>
      <div className="packs2d">
        {d.bp.map((c, i) => (
          <div key={i} className="pack2d" title={`${i + 1} BP: ${c} finished swaps`}>
            <span className="cap" /><span className="body"><i style={{ height: `${bpTot ? (c / bpTot) * 100 : 0}%` }} /></span>
            <span className="mono small">{i + 1} BP</span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function EnergyDeck({ d }: { d: EnergyData }) {
  const total = d.success + d.failed
  const bpTot = d.bp[0] + d.bp[1] + d.bp[2]
  return (
    <section className="card deck energy" aria-label="Energy core">
      <div className="energy-grid">
        <Stage load={loadEnergy} data={d} height="clamp(220px, 24vw, 300px)" className="energy-stage"
          label={`3D energy core: success rate ${d.rate === null ? 'not available' : d.rate.toFixed(1) + '%'}, ${d.active} swaps running`}
          fallback={<EnergyFallback d={d} />} />
        <div className="energy-side">
          <div className="eyebrow">Energy core</div>
          <div className="deck-title">Outcome ring, live activity and BP mix — from the records in view</div>
          <dl className="estats">
            <div className="es t-green"><dt>Success rate</dt><dd className="mono">{d.rate === null ? '—' : `${d.rate.toFixed(1)}%`}</dd><small>{d.success} ok · {d.failed} failed</small></div>
            <div className="es t-blue"><dt>Running now</dt><dd className="mono">{d.active}</dd><small>core pulse follows live swaps</small></div>
            <div className="es t-amber"><dt>In cooldown</dt><dd className="mono">{d.cooling}</dd><small>900 s VIN lock</small></div>
            <div className="es t-cyan"><dt>BP mix</dt><dd className="mono">{bpTot ? d.bp.map((c) => Math.round((c / bpTot) * 100)).join(' / ') : '—'}</dd><small>1 · 2 · 3 BP share %</small></div>
          </dl>
          {!total && <div className="dim small">The ring fills in once swaps are finished.</div>}
        </div>
      </div>
    </section>
  )
}
