import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, ApiError, FAILURE_CATEGORIES, type Mode, type Session, type Swap, type SwapStep, type Vehicle, type VType } from './api'
import { fmtClock, fmtSecs, fmtTime } from './format'
import { Badge, ErrorBanner, Field, Modal, Seg, useToast } from './ui'

const VIN_OK = /^[A-Z0-9]{17}$/

/** The stations a swap can be recorded at (fixed list — no free typing). */
export const STATIONS = ['ST 01', 'ST 02', 'ST 03', 'ST 04', 'ST 05'] as const
/** The VIN's own station from its swap records, when it is one of the listed stations. */
const knownStation = (v?: Vehicle) => {
  const s = (v?.current_swap?.station ?? v?.last_swap?.station ?? '').trim()
  return (STATIONS as readonly string[]).includes(s) ? s : ''
}

// ---------------------------------------------------------------- start
export function StartForm({ vehicles, sessions, fixedVin, now, onStarted, onCancel, defaultSession }: {
  vehicles: Vehicle[]; sessions: Session[]; fixedVin?: string; now: number; defaultSession?: number
  onStarted: (s: Swap) => void; onCancel?: () => void
}) {
  const toast = useToast()
  const open = sessions.filter((s) => s.status === 'OPEN')
  const fixedV = fixedVin ? vehicles.find((v) => v.vin === fixedVin) : undefined
  const [source, setSource] = useState<'registered' | 'manual'>(fixedVin || vehicles.length ? 'registered' : 'manual')
  const [vin, setVin] = useState(fixedVin ?? '')
  const [type, setType] = useState<VType>(fixedV?.display_type ?? 'FLEET')
  const [mode, setMode] = useState<Mode>(fixedV?.display_mode ?? 'ONLINE')
  const [bp, setBp] = useState<number>(fixedV?.display_bp ?? 2)
  const [session, setSession] = useState<string>(String(defaultSession ?? open[0]?.id ?? ''))
  const [station, setStation] = useState(knownStation(fixedV))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<ApiError | null>(null)

  useEffect(() => { if (!session && open[0]) setSession(String(open[0].id)) }, [open, session])
  const cleanVin = vin.trim().toUpperCase()
  const selected = useMemo(() => vehicles.find((v) => v.vin === cleanVin), [vehicles, cleanVin])
  const pickVehicle = (v: string) => {
    setVin(v)
    const x = vehicles.find((q) => q.vin === v)
    if (x) { setType(x.display_type); setMode(x.display_mode); setBp(x.display_bp); const k = knownStation(x); if (k) setStation(k) }
  }
  const blocked = selected && (selected.status === 'IN_PROGRESS' || selected.cooldown_active || !selected.active)
  const rem = selected?.cooldown_until ? Math.max(0, (Date.parse(selected.cooldown_until) - now) / 1000) : 0
  const vinValid = VIN_OK.test(cleanVin)
  const sessionSel = open.find((s) => String(s.id) === session)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setErr(null)
    try {
      const s = await api.post<Swap>('/swaps/start', { vin: cleanVin, vehicle_type: type, swap_mode: mode, bp_config: bp, session_id: Number(session), station: station || null, external_txn_id: null })
      toast({ kind: 'info', title: 'Swap started', text: `${s.vin} · ${s.txn_id}` })
      onStarted(s)
    } catch (e2) { setErr(e2 as ApiError) } finally { setBusy(false) }
  }

  return (
    <form className="stack" onSubmit={submit}>
      {!open.length && <div className="banner warn">No open test session. Create one in <a href="#/sessions">Test Sessions</a> – every swap must belong to a session.</div>}
      {!fixedVin && (
        <Field label="VIN source" required>
          <Seg value={source} onChange={(v) => { setSource(v); setVin('') }} options={[{ value: 'registered', label: 'Registered vehicle' }, { value: 'manual', label: 'Manual entry' }]} />
        </Field>
      )}
      <Field label="VIN ID" required hint={source === 'manual' && !fixedVin ? '17 letters/digits. An unregistered VIN is registered automatically.' : undefined}>
        {fixedVin ? <input type="text" value={fixedVin} readOnly className="mono" />
          : source === 'registered'
            ? <select value={cleanVin} onChange={(e) => pickVehicle(e.target.value)} required><option value="">Select vehicle…</option>
              {vehicles.filter((v) => v.active).map((v) => <option key={v.vin} value={v.vin}>{v.vin}{v.label ? ` — ${v.label}` : ''}{v.status === 'IN_PROGRESS' ? '  (swap in progress)' : v.cooldown_active ? '  (cooldown)' : ''}</option>)}</select>
            : <input type="text" className="mono" value={vin} maxLength={17} placeholder="e.g. HF1NWL500P1502832" onChange={(e) => setVin(e.target.value.toUpperCase())} required aria-invalid={!!vin && !vinValid} />}
      </Field>
      {blocked && selected && (
        <div className="banner warn">{selected.status === 'IN_PROGRESS' ? 'This vehicle already has an open swap.' : !selected.active ? 'This vehicle is inactive.' : `VIN cooldown active – next swap allowed in ${fmtClock(rem)}. The server will reject an earlier start.`}</div>
      )}
      <div className="grid g2">
        <Field label="Station" required>
          <select className={`st-select ${station ? 'chosen' : ''}`} aria-label="Station" value={station} onChange={(e) => setStation(e.target.value)} required>
            <option value="">Select Station</option>{STATIONS.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </Field>
        <Field label="Swap mode" required><Seg value={mode} onChange={setMode} options={[{ value: 'ONLINE', label: 'Online' }, { value: 'OFFLINE', label: 'Offline' }]} /></Field>
      </div>
      {/* A registered VIN brings its own type and BP from Vehicle Management; only a brand-new VIN asks for them once. */}
      {source === 'manual' && !selected && !fixedVin && (
        <div className="grid g2">
          <Field label="Fleet / Retail" required><Seg value={type} onChange={setType} options={[{ value: 'FLEET', label: 'Fleet' }, { value: 'RETAIL', label: 'Retail' }]} /></Field>
          <Field label="Battery packs" required><Seg value={bp} onChange={setBp} options={[1, 2, 3].map((n) => ({ value: n, label: `${n} BP` }))} /></Field>
        </div>
      )}
      <Field label="Test session" required>
        <select value={session} onChange={(e) => setSession(e.target.value)} required>
          <option value="">Select session…</option>{open.map((s) => <option key={s.id} value={s.id}>{s.session_code} — {s.scope}</option>)}
        </select>
      </Field>
      {sessionSel && (sessionSel.swap_modes.length > 0 && !sessionSel.swap_modes.includes(mode)) && <div className="banner info">Note: this session's declared scope does not list {mode.toLowerCase()} mode.</div>}
      <ErrorBanner error={err} />
      <div className="row">
        {onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}
        <button className="btn primary right" disabled={busy || !vinValid || !session || !station}>{busy ? 'Starting…' : '▶ Start swap'}</button>
      </div>
    </form>
  )
}

// ---------------------------------------------------------------- result
export function ResultForm({ swap, onDone, defaultResult }: { swap: Swap; onDone: (s: Swap) => void; defaultResult?: 'SUCCESS' | 'FAILED' }) {
  const toast = useToast()
  const [result, setResult] = useState<'SUCCESS' | 'FAILED' | ''>(defaultResult ?? '')
  const [cat, setCat] = useState(''); const [reason, setReason] = useState(''); const [code, setCode] = useState('')
  const [desc, setDesc] = useState(''); const [remarks, setRemarks] = useState(''); const ext = swap.external_txn_id ?? ''
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<ApiError | null>(null)
  const failed = result === 'FAILED'
  const ready = result === 'SUCCESS' || (failed && cat && reason.trim())

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!result) return
    setBusy(true); setErr(null)
    try {
      const s = await api.post<Swap>(`/swaps/${swap.txn_id}/result`, {
        result, remarks: remarks || null, external_txn_id: ext || null,
        failure: failed ? { category: cat, reason, error_code: code || null, description: desc || null } : null,
      })
      toast({ kind: s.status === 'SUCCESS' ? 'ok' : 'bad', title: s.status === 'SUCCESS' ? 'Swap recorded as successful' : 'Swap recorded as failed', text: `${s.vin} · ${s.txn_id}` })
      onDone(s)
    } catch (e2) { setErr(e2 as ApiError) } finally { setBusy(false) }
  }
  return (
    <form className="stack" onSubmit={submit}>
      <div className="banner info">
        <span>Swap <b className="mono">{swap.vin}</b> ended — duration <b className="mono">{fmtClock(swap.duration_sec)}</b>. The 15-minute cooldown is already running from the end timestamp. Record the outcome:</span>
      </div>
      <Field label="Swap result" required>
        <Seg value={result} onChange={setResult} tone options={[{ value: 'SUCCESS', label: '✓ Success', tone: 'ok' }, { value: 'FAILED', label: '✕ Failed', tone: 'bad' }]} />
      </Field>
      {failed && (
        <>
          <div className="grid g2">
            <Field label="Failure classification" required>
              <select value={cat} onChange={(e) => setCat(e.target.value)} required><option value="">Select category…</option>{FAILURE_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</select>
            </Field>
            <Field label="Error code"><input type="text" value={code} maxLength={60} onChange={(e) => setCode(e.target.value)} placeholder="e.g. E101" /></Field>
          </div>
          <Field label="Failure reason" required><input type="text" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Short reason, e.g. Latch jam" required /></Field>
          <Field label="Failure description"><textarea value={desc} maxLength={2000} onChange={(e) => setDesc(e.target.value)} /></Field>
        </>
      )}
      <Field label="Tester remarks"><input type="text" value={remarks} maxLength={1000} onChange={(e) => setRemarks(e.target.value)} /></Field>
      <ErrorBanner error={err} />
      <div className="row"><button className={`btn right ${failed ? 'red' : 'green'}`} disabled={busy || !ready}>{busy ? 'Saving…' : 'Save result'}</button></div>
    </form>
  )
}

export function ResultModal({ swap, onClose, onDone, defaultResult }: { swap: Swap | null; onClose: () => void; onDone: (s: Swap) => void; defaultResult?: 'SUCCESS' | 'FAILED' }) {
  return <Modal open={!!swap} onClose={onClose} title="Record swap result">{swap && <ResultForm swap={swap} onDone={onDone} defaultResult={defaultResult} />}</Modal>
}

// ---------------------------------------------------------------- void
export function VoidModal({ swap, onClose, onDone }: { swap: Swap | { txn_id: string; vin: string } | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<ApiError | null>(null)
  useEffect(() => { setReason(''); setErr(null) }, [swap?.txn_id])
  const go = async () => {
    if (!swap) return
    setBusy(true); setErr(null)
    try { await api.post(`/swaps/${swap.txn_id}/void`, { reason }); toast({ kind: 'info', title: 'Swap voided', text: swap.txn_id }); onDone() }
    catch (e) { setErr(e as ApiError) } finally { setBusy(false) }
  }
  return (
    <Modal open={!!swap} onClose={onClose} title="Void running swap">
      <div className="stack">
        <div className="banner warn">Use only for a swap started by mistake. The record is kept (never deleted) and the void is audited. A swap that has ended cannot be voided.</div>
        <Field label="Reason" required><input type="text" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Why is this swap being voided?" /></Field>
        <ErrorBanner error={err} />
        <div className="row"><button className="btn" onClick={onClose}>Cancel</button><button className="btn red right" disabled={busy || reason.trim().length < 3} onClick={go}>Void swap</button></div>
      </div>
    </Modal>
  )
}

/** End → immediately stops the timer on the server, then asks for the result. */
export function useSwapFlow(onChanged?: () => void) {
  const toast = useToast()
  const [pending, setPending] = useState<Swap | null>(null)
  const [pendingFail, setPendingFail] = useState(false)
  const [voiding, setVoiding] = useState<{ txn_id: string; vin: string } | null>(null)
  const end = async (txn: string) => {
    try {
      const s = await api.post<Swap>(`/swaps/${txn}/end`, {})
      onChanged?.()
      setPending(s)
    } catch (e) { toast({ kind: 'bad', title: 'Could not end swap', text: (e as Error).message }); onChanged?.() }
  }
  /** One step button: the server stamps the time and enforces the order. */
  const step = async (txn: string, key: string) => {
    try { await api.post<Swap>(`/swaps/${txn}/step`, { key }) } catch (e) { toast({ kind: 'bad', title: 'Step not recorded', text: (e as Error).message }) }
    onChanged?.()
  }
  /** "Swap completed": stops the timer and records Success in one action (needs every step first). */
  const complete = async (txn: string) => {
    try {
      const s = await api.post<Swap>(`/swaps/${txn}/end`, { result: 'SUCCESS', require_steps: true })
      toast({ kind: 'ok', title: 'Swap completed', text: `${s.vin} · ${fmtClock(s.duration_sec)}` })
    } catch (e) { toast({ kind: 'bad', title: 'Could not complete swap', text: (e as Error).message }) }
    onChanged?.()
  }
  /** "Swap failed": stops the timer now, then asks for the mandatory failure details. */
  const fail = async (txn: string) => {
    try { const s = await api.post<Swap>(`/swaps/${txn}/end`, {}); setPendingFail(true); setPending(s) }
    catch (e) { toast({ kind: 'bad', title: 'Could not end swap', text: (e as Error).message }) }
    onChanged?.()
  }
  const recordFor = async (txn: string) => {
    try { setPending(await api.get<Swap>(`/swaps/${txn}`)) } catch (e) { toast({ kind: 'bad', title: 'Could not load swap', text: (e as Error).message }) }
  }
  const modals: ReactNode = (
    <>
      <ResultModal swap={pending} defaultResult={pendingFail ? 'FAILED' : undefined} onClose={() => { setPending(null); setPendingFail(false); onChanged?.() }} onDone={() => { setPending(null); setPendingFail(false); onChanged?.() }} />
      <VoidModal swap={voiding} onClose={() => setVoiding(null)} onDone={() => { setVoiding(null); onChanged?.() }} />
    </>
  )
  return { end, step, complete, fail, recordFor, voidSwap: setVoiding, modals }
}

/** Fleet/Retail + Online/Offline chips. The BP chip is shown only where it is asked for (vehicle registry). */
export const modeBadges = (mode: string, type: string, bp?: number) => (
  <span className="row" style={{ gap: 6 }}>
    <Badge status={type} nodot />
    <span className={`badge mode-ind ${mode === 'ONLINE' ? 'on' : 'off'}`} title={mode === 'ONLINE' ? 'Online swap mode' : 'Offline swap mode'}><i />{mode === 'ONLINE' ? 'Online' : 'Offline'}</span>
    {bp !== undefined && <span className="badge b-grey nodot">{bp} BP</span>}
  </span>
)

/** Visual progression of a running swap: how many step buttons are stamped. Sits above the step line. */
export function SwapProgress({ steps }: { steps?: SwapStep[] }) {
  const list = (steps ?? []).filter((s) => s.kind === 'step')
  const done = list.filter((s) => s.done).length
  const pct = list.length ? (done / list.length) * 100 : 0
  return (
    <div className={`swap-prog ${done === list.length && list.length ? 'full' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={list.length} aria-valuenow={done} aria-label="Swap step progress">
      <div className="sp-track">{list.map((s) => <span key={s.key} className={s.done ? 'on' : ''} />)}<i style={{ width: `${pct}%` }} /></div>
      <span className="mono sp-n">{done}<span className="dim">/{list.length}</span></span>
    </div>
  )
}

/** The swap as one line of buttons: key off → key fob → TOTP BLE → (BP in / out of station) → Completed … Failed (always last).
 *  Every button records only its own step (key off and key fob never trigger each other). */
export function StepLine({ swap, onStep, onComplete, onFail }: {
  swap: { txn_id: string; steps?: SwapStep[]; next_step?: string | null; steps_ready_to_complete?: boolean }
  onStep: (key: string) => void; onComplete: () => void; onFail: () => void
}) {
  const steps = swap.steps ?? []
  let n = 0
  return (
    <div className="stepline" data-testid={`steps-${swap.txn_id}`}>
      {steps.map((st) => {
        if (st.kind === 'fail') return (
          <button key={st.key} type="button" className="step fail" onClick={onFail} data-step={st.key}>
            <span className="s-label">✕ {st.label}</span><span className="s-time">stops timer · details required</span>
          </button>)
        if (st.kind === 'complete') return (
          <button key={st.key} type="button" className="step complete" disabled={!swap.steps_ready_to_complete} onClick={onComplete} data-step={st.key}
            title={swap.steps_ready_to_complete ? '' : 'Record every earlier step first'}>
            <span className="s-label">✓ {st.label}</span><span className="s-time">{swap.steps_ready_to_complete ? 'stops timer · success' : 'after all steps'}</span>
          </button>)
        n += 1
        const isNext = swap.next_step === st.key
        return (
          <button key={st.key} type="button" className={`step ${st.done ? 'done' : isNext ? 'next' : 'locked'}`} disabled={st.done || !isNext} data-step={st.key}
            onClick={() => onStep(st.key)}>
            <span className="s-label"><i>{n}</i>{st.label}</span>
            <span className="s-time">{st.done ? <>{fmtTime(st.ts)}{st.since_prev_sec !== null && <> · +{fmtSecs(st.since_prev_sec)}</>}</> : isNext ? 'tap when done' : 'waiting'}</span>
          </button>)
      })}
    </div>
  )
}

/** Step times table used in the swap detail drawer. */
export function StepTable({ steps }: { steps: SwapStep[] }) {
  return (
    <table className="tbl">
      <thead><tr><th>Step</th><th>Time</th><th>From start</th><th>From previous</th></tr></thead>
      <tbody>
        {steps.filter((s) => s.done || s.kind === 'step').map((s) => (
          <tr key={s.key}><td>{s.label}</td><td className="mono">{s.done ? fmtTime(s.ts) : '—'}</td>
            <td className="mono">{s.since_start_sec !== null ? fmtClock(s.since_start_sec) : '—'}</td>
            <td className="mono">{s.since_prev_sec !== null ? `+${fmtSecs(s.since_prev_sec)}` : '—'}</td></tr>))}
      </tbody>
    </table>
  )
}
