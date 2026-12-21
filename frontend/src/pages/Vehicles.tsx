import { useState } from 'react'
import { api, ApiError, catLabel, type Mode, type Vehicle, type VType } from '../api'
import { fmtDateTime, fmtSecs } from '../format'
import { useData, useNow } from '../live'
import { Badge, Card, Drawer, Empty, ErrorBanner, Field, Loading, Modal, PageHeader, Seg, statusLabel, useToast } from '../ui'
import { modeBadges } from '../swapui'
import { fmtClock } from '../format'

const VIN_OK = /^[A-Z0-9]{17}$/

function VehicleForm({ initial, onDone, onCancel }: { initial?: Vehicle; onDone: () => void; onCancel: () => void }) {
  const toast = useToast()
  const [vin, setVin] = useState(initial?.vin ?? ''); const [label, setLabel] = useState(initial?.label ?? '')
  const [type, setType] = useState<VType>(initial?.vehicle_type ?? 'FLEET'); const [mode, setMode] = useState<Mode>(initial?.swap_mode ?? 'ONLINE')
  const [bp, setBp] = useState(initial?.bp_config ?? 2); const [active, setActive] = useState(initial?.active ?? true)
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<ApiError | null>(null)
  const v = vin.trim().toUpperCase()
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null)
    try {
      if (initial) await api.patch(`/vehicles/${initial.vin}`, { vehicle_type: type, swap_mode: mode, bp_config: bp, label: label || null, active })
      else await api.post('/vehicles', { vin: v, vehicle_type: type, swap_mode: mode, bp_config: bp, label: label || null })
      toast({ kind: 'ok', title: initial ? 'Vehicle updated' : 'Vehicle registered', text: v }); onDone()
    } catch (e2) { setErr(e2 as ApiError) } finally { setBusy(false) }
  }
  return (
    <form className="stack" onSubmit={submit}>
      <Field label="VIN ID" required hint="17 letters/digits"><input type="text" className="mono" value={vin} onChange={(e) => setVin(e.target.value.toUpperCase())} maxLength={17} readOnly={!!initial} required /></Field>
      <Field label="Label / description"><input type="text" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} placeholder="e.g. Test bench 1" /></Field>
      <div className="grid g3">
        <Field label="Default vehicle type"><Seg value={type} onChange={setType} options={[{ value: 'FLEET', label: 'Fleet' }, { value: 'RETAIL', label: 'Retail' }]} /></Field>
        <Field label="Default swap mode"><Seg value={mode} onChange={setMode} options={[{ value: 'ONLINE', label: 'Online' }, { value: 'OFFLINE', label: 'Offline' }]} /></Field>
        <Field label="Default BP config"><Seg value={bp} onChange={setBp} options={[1, 2, 3].map((n) => ({ value: n, label: `${n} BP` }))} /></Field>
      </div>
      {initial && <label className="row"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Vehicle is active (inactive vehicles cannot start swaps)</label>}
      <div className="dim small">Defaults pre-fill the swap form; the configuration actually used is recorded on every transaction.</div>
      <ErrorBanner error={err} />
      <div className="row"><button type="button" className="btn" onClick={onCancel}>Cancel</button><button className="btn primary right" disabled={busy || (!initial && !VIN_OK.test(v))}>{initial ? 'Save changes' : 'Register vehicle'}</button></div>
    </form>
  )
}

export default function Vehicles() {
  const now = useNow(1000)
  const { data, error, loading, reload } = useData(() => api.get<{ items: Vehicle[] }>('/vehicles'), [])
  const [edit, setEdit] = useState<Vehicle | 'new' | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const detail = useData(() => (sel ? api.get<Vehicle>(`/vehicles/${sel}`) : Promise.resolve(null)), [sel])
  return (
    <>
      <PageHeader title="Vehicle management" sub="Register vehicles and their default configuration. Any number of vehicles can be added." actions={<button className="btn primary w-only" onClick={() => setEdit('new')}>+ Register vehicle</button>} />
      <ErrorBanner error={error} />
      <Card>
        {loading && !data ? <Loading /> : !data?.items.length ? <Empty title="No vehicles registered yet" text="Click “Register vehicle” to add the first one." /> : (
          <div className="tbl-wrap"><table>
            <thead><tr><th>VIN</th><th>Label</th><th>Defaults</th><th>Status</th><th>Cooldown</th><th className="num">Attempts</th><th className="num">Failed</th><th>Last swap</th><th /></tr></thead>
            <tbody>{data.items.map((v) => {
              const left = v.cooldown_until ? (Date.parse(v.cooldown_until) - now) / 1000 : 0
              return (
                <tr key={v.vin} className="click" onClick={() => setSel(v.vin)}>
                  <td className="mono">{v.vin}</td><td>{v.label ?? <span className="dim">—</span>}</td>
                  <td>{modeBadges(v.swap_mode, v.vehicle_type, v.bp_config)}</td>
                  <td><Badge status={v.status} label={v.awaiting_result ? 'Awaiting result' : statusLabel(v.status)} /></td>
                  <td className="mono">{v.cooldown_active && left > 0 ? fmtClock(left) : '—'}</td>
                  <td className="num">{v.attempts}</td><td className="num">{v.failures}</td>
                  <td>{v.last_swap ? <><Badge status={v.last_swap.status} nodot /> <span className="dim small">{fmtDateTime(v.last_swap.start_ts)}</span></> : <span className="dim">never</span>}</td>
                  <td><button className="btn sm w-only" onClick={(e) => { e.stopPropagation(); setEdit(v) }}>Edit</button></td>
                </tr>)
            })}</tbody></table></div>
        )}
      </Card>
      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit === 'new' || !edit ? 'Register vehicle' : `Edit ${edit.vin}`}>
        {edit && <VehicleForm initial={edit === 'new' ? undefined : edit} onDone={() => { setEdit(null); reload() }} onCancel={() => setEdit(null)} />}
      </Modal>
      <Drawer open={!!sel} onClose={() => setSel(null)}>
        {detail.data && (
          <div className="stack">
            <div><h2 className="mono" style={{ fontSize: 18 }}>{detail.data.vin}</h2><div className="row" style={{ marginTop: 6 }}><Badge status={detail.data.status} />{modeBadges(detail.data.swap_mode, detail.data.vehicle_type, detail.data.bp_config)}</div></div>
            <div className="grid g3"><Card><div className="lbl">Attempts</div><b style={{ fontSize: 22 }}>{detail.data.attempts}</b></Card><Card><div className="lbl">Successful</div><b style={{ fontSize: 22, color: 'var(--green)' }}>{detail.data.successes}</b></Card><Card><div className="lbl">Failed</div><b style={{ fontSize: 22, color: 'var(--red)' }}>{detail.data.failures}</b></Card></div>
            <Card title="Failure history">
              {!detail.data.failure_history?.length ? <Empty title="No failures recorded" /> : (
                <div className="stack" style={{ gap: 8 }}>{detail.data.failure_history.map((f) => (
                  <div key={f.txn_id} className="alert warning"><div><b>{f.failure_reason}</b> <span className="mono dim small">{f.error_code && `[${f.error_code}]`}</span>
                    <div className="muted small">{catLabel(f.failure_category)} · {fmtDateTime(f.start_ts)} · {fmtSecs(f.duration_sec)} · {f.swap_mode === 'ONLINE' ? 'Online' : 'Offline'} {f.bp_config} BP</div>
                    {f.failure_description && <div className="small">{f.failure_description}</div>}</div></div>))}</div>)}
            </Card>
            <div className="row"><a className="btn" href="#/performance">Performance profile →</a><a className="btn" href="#/timeline">Timeline →</a></div>
          </div>
        )}
      </Drawer>
    </>
  )
}
