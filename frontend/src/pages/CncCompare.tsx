import { Fragment, useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api, csvUrl } from '../api'
import { fmtDateTime, fmtSecs, modeLabel, typeLabel } from '../format'
import { useData } from '../live'
import { axis, Badge, Card, COLORS, Drawer, Empty, emptyFilters, ErrorBanner, Field, FilterBar, Kpi, Loading, PageHeader, toParams, tooltipStyle, useToast } from '../ui'
import { tzOffsetMin } from '../api'

interface Side { txn_id: string | null; id?: number; external_txn_id?: string | null; vin: string; vehicle_type: string | null; bp: number | null; start: string; end: string | null; duration: number | null; status: string; reason: string | null; mode?: string; station?: string | null; status_raw?: string; error_code?: string | null }
interface Diff { field: string; manual: unknown; cnc: unknown; delta_sec: number | null; severity: string; message: string }
interface Row { row_id: number; classification: string; match_method: string | null; manual: Side | null; cnc: Side | null; differences: Diff[]; review_reason: string | null; candidate_ids: (string | number)[]; vin: string; date: string; mode: string; vehicle_type: string; review: { decision: string; note: string | null } | null }
interface Grp { key: string; total: number; matched: number; mismatch: number; manual_only: number; cnc_only: number; review_required: number }
interface Cmp {
  summary: { total_manual: number; total_cnc: number; matched: number; mismatch: number; manual_only: number; cnc_only: number; review_required: number; diff_counts: Record<string, number>; start_offset_hint: { message: string } | null; by_vin: Grp[]; by_date: Grp[]; by_mode: Grp[]; by_vehicle_type: Grp[] }
  rows: Row[]; tolerance_sec: number; review_window_sec: number
}
interface ImpLite { id: number; filename: string }

const CLASSES = ['MATCHED', 'MISMATCH', 'MANUAL_ONLY', 'CNC_ONLY', 'REVIEW_REQUIRED']
const METHOD: Record<string, string> = { TRANSACTION_ID: 'Transaction ID', ATTRIBUTES: 'VIN + time', MANUAL_REVIEW: 'Reviewer-confirmed', CANDIDATE: 'Candidate (unconfirmed)', AMBIGUOUS: 'Ambiguous' }
const TABS = [['tx', 'Transactions'], ['vin', 'VIN-wise'], ['date', 'Date-wise'], ['mode', 'Online / Offline'], ['type', 'Fleet / Retail']] as const

function Breakdown({ data, label }: { data: Grp[]; label: (k: string) => string }) {
  if (!data.length) return <Empty title="No data" />
  return (
    <div className="stack">
      <ResponsiveContainer width="100%" height={Math.max(220, Math.min(480, data.length * 34 + 60))}>
        <BarChart data={data.map((d) => ({ ...d, key: label(d.key) }))} layout={data.length > 8 ? 'vertical' : 'horizontal'}>
          <CartesianGrid stroke="#1a1a1a" />
          {data.length > 8 ? <><XAxis type="number" allowDecimals={false} {...axis} /><YAxis type="category" dataKey="key" width={150} {...axis} /></> : <><XAxis dataKey="key" {...axis} /><YAxis allowDecimals={false} {...axis} /></>}
          <Tooltip {...tooltipStyle} /><Legend />
          <Bar dataKey="matched" name="Matched" stackId="a" fill={COLORS.green} /><Bar dataKey="mismatch" name="Mismatch" stackId="a" fill={COLORS.red} />
          <Bar dataKey="manual_only" name="Manual only" stackId="a" fill={COLORS.blue} /><Bar dataKey="cnc_only" name="CNC only" stackId="a" fill={COLORS.amber} /><Bar dataKey="review_required" name="Review" stackId="a" fill={COLORS.purple} />
        </BarChart>
      </ResponsiveContainer>
      <div className="tbl-wrap"><table><thead><tr><th>Group</th><th className="num">Total</th><th className="num">Matched</th><th className="num">Mismatch</th><th className="num">Manual only</th><th className="num">CNC only</th><th className="num">Review</th></tr></thead>
        <tbody>{data.map((d) => <tr key={d.key}><td className="mono">{label(d.key)}</td><td className="num">{d.total}</td><td className="num">{d.matched}</td><td className="num">{d.mismatch}</td><td className="num">{d.manual_only}</td><td className="num">{d.cnc_only}</td><td className="num">{d.review_required}</td></tr>)}</tbody></table></div>
    </div>
  )
}

function Inspector({ row, all, tol, onClose, onReview }: { row: Row | null; all: Row[]; tol: number; onClose: () => void; onReview: (m: string, c: number, d: 'CONFIRMED_MATCH' | 'REJECTED_MATCH') => void }) {
  const cncById = useMemo(() => new Map(all.filter((r) => r.cnc).map((r) => [r.cnc!.id, r.cnc!])), [all])
  const manById = useMemo(() => new Map(all.filter((r) => r.manual).map((r) => [r.manual!.txn_id, r.manual!])), [all])
  if (!row) return <Drawer open={false} onClose={onClose}><div /></Drawer>
  const m = row.manual, c = row.cnc
  const diffOf = (f: string) => row.differences.find((d) => d.field === f)
  const lines: { label: string; f?: string; m: string; c: string }[] = [
    { label: 'Transaction ID', m: m?.txn_id ?? '—', c: c?.txn_id ?? '—' },
    { label: 'VIN', f: 'vin', m: m?.vin ?? '—', c: c?.vin ?? '—' },
    { label: 'Vehicle type', f: 'vehicle_type', m: m ? typeLabel(m.vehicle_type ?? '') : '—', c: c?.vehicle_type ? typeLabel(c.vehicle_type) : '—' },
    { label: 'BP configuration', f: 'bp_config', m: m ? `${m.bp} BP` : '—', c: c?.bp ? `${c.bp} BP` : '—' },
    { label: 'Start time', f: 'start_time', m: m ? fmtDateTime(m.start) : '—', c: c ? fmtDateTime(c.start) : '—' },
    { label: 'End time', f: 'end_time', m: m ? fmtDateTime(m.end) : '—', c: c ? fmtDateTime(c.end) : '—' },
    { label: 'Duration', f: 'duration', m: m ? fmtSecs(m.duration) : '—', c: c ? fmtSecs(c.duration) : '—' },
    { label: 'Swap status', f: 'status', m: m?.status ?? '—', c: c ? `${c.status}${c.status === 'UNKNOWN' ? ` (“${c.status_raw}”)` : ''}` : '—' },
    { label: 'Failure reason', f: 'failure_reason', m: m?.reason ?? '—', c: c?.reason ?? '—' },
    { label: 'Mode / station (manual only)', m: m ? `${modeLabel(m.mode ?? '')} · ${m.station ?? 'no station'}` : '—', c: c?.station ? `station ${c.station}` : '—' },
  ]
  const paired = !!m && !!c
  return (
    <Drawer open onClose={onClose}>
      <div className="stack">
        <div className="row"><h2 className="mono" style={{ fontSize: 17 }}>{row.vin}</h2><span className="right"><Badge status={row.classification} /></span></div>
        <div className="muted small">{row.match_method ? `Paired by: ${METHOD[row.match_method]}` : 'Not paired'} · tolerance ±{tol}s</div>
        {row.review_reason && <div className="banner info">{row.review_reason}</div>}
        {paired && (
          <div className="tbl-wrap"><table>
            <thead><tr><th>Field</th><th>Manual</th><th>CNC</th></tr></thead>
            <tbody>{lines.map((l) => {
              const d = l.f ? diffOf(l.f) : undefined
              return (
                <Fragment key={l.label}>
                  <tr className={d ? (d.severity === 'info' ? 'info-row' : 'diff-row') : ''}><td>{l.label}</td><td className="mono small">{l.m}</td><td className="mono small">{l.c}</td></tr>
                  {d && <tr className={d.severity === 'info' ? 'info-row' : 'diff-row'}><td colSpan={3} className="small" style={{ paddingTop: 0, color: d.severity === 'info' ? 'var(--amber)' : 'var(--red)' }}>↳ {d.message}{d.delta_sec !== null && ` (Δ ${d.delta_sec > 0 ? '+' : ''}${d.delta_sec}s)`}</td></tr>}
                </Fragment>)
            })}</tbody></table></div>
        )}
        {!paired && (
          <div className="tbl-wrap"><table><thead><tr><th>Field</th><th>{m ? 'Manual record' : 'CNC record'}</th></tr></thead>
            <tbody>{lines.map((l) => <tr key={l.label}><td>{l.label}</td><td className="mono small">{m ? l.m : l.c}</td></tr>)}</tbody></table></div>
        )}
        {paired && row.differences.length === 0 && <div className="banner ok">✓ All compared fields agree within tolerance.</div>}
        {row.differences.some((d) => d.severity !== 'info') && (
          <Card title="Differences"><div className="stack" style={{ gap: 6 }}>{row.differences.map((d, i) => <div key={i} className="small"><Badge status={d.severity === 'info' ? 'info' : 'MISMATCH'} label={d.severity === 'info' ? 'info' : 'diff'} /> <b>{d.field}</b> — {d.message} <span className="mono dim">manual: {String(d.manual ?? '—')} · CNC: {String(d.cnc ?? '—')}</span></div>)}</div></Card>)}

        {row.review && <div className="banner info">Reviewer decision: <b>{row.review.decision.replace('_', ' ')}</b>{row.review.note && ` — ${row.review.note}`}</div>}
        {paired && row.match_method !== 'TRANSACTION_ID' && (
          <div className="row">
            {row.match_method === 'CANDIDATE' && <button className="btn green w-only" onClick={() => onReview(m!.txn_id!, c!.id!, 'CONFIRMED_MATCH')}>✓ Confirm these are the same swap</button>}
            <button className="btn red w-only" onClick={() => onReview(m!.txn_id!, c!.id!, 'REJECTED_MATCH')}>✕ Not the same swap</button>
          </div>)}
        {row.classification === 'REVIEW_REQUIRED' && !paired && row.candidate_ids.length > 0 && (
          <Card title="Possible counterparts — choose the correct one">
            <div className="stack" style={{ gap: 8 }}>
              {row.candidate_ids.map((cid) => {
                const cand = m ? cncById.get(cid as number) : manById.get(cid as string)
                if (!cand) return <div key={String(cid)} className="small muted">Candidate {String(cid)} (outside the current filters)</div>
                return (
                  <div key={String(cid)} className="alert"><div className="small"><b className="mono">{cand.txn_id ?? `#${cand.id}`}</b> · {cand.status} · {fmtDateTime(cand.start)} · {fmtSecs(cand.duration)}</div>
                    <button className="btn sm green right w-only" onClick={() => (m ? onReview(m.txn_id!, cid as number, 'CONFIRMED_MATCH') : onReview(cid as string, c!.id!, 'CONFIRMED_MATCH'))}>Match</button></div>)
              })}
            </div>
          </Card>)}
        <div className="dim small">Original manual and CNC records are never modified. Review decisions only affect how records are paired and are audit-logged.</div>
      </div>
    </Drawer>
  )
}

export default function CncCompare() {
  const toast = useToast()
  const [f, setF] = useState(emptyFilters)
  const [tol, setTol] = useState('')
  const [imp, setImp] = useState('')
  const [vin, setVin] = useState('')
  const [cls, setCls] = useState('')
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('tx')
  const [sel, setSel] = useState<number | null>(null)
  const imports = useData(() => api.get<{ items: ImpLite[] }>('/cnc/imports'), [])
  const settings = useData(() => api.get<{ settings: { compare_tolerance_sec: number } }>('/settings'), [], { live: false })
  const p = { date_from: toParams(f).date_from, date_to: toParams(f).date_to, tz: tzOffsetMin(), tolerance: tol || undefined, import_id: imp || undefined, vin: vin.trim().toUpperCase() || undefined }
  const { data, error, loading, reload } = useData(() => api.get<Cmp>('/compare', p), [JSON.stringify(p)])
  const s = data?.summary
  const rows = (data?.rows ?? []).filter((r) => !cls || r.classification === cls)
  const row = data?.rows.find((r) => r.row_id === sel) ?? null
  const review = async (m: string, c: number, d: 'CONFIRMED_MATCH' | 'REJECTED_MATCH') => {
    try { await api.post('/compare/review', { manual_txn_id: m, cnc_record_id: c, decision: d }); toast({ kind: 'ok', title: d === 'CONFIRMED_MATCH' ? 'Pairing confirmed' : 'Pairing rejected' }); setSel(null); reload() }
    catch (e) { toast({ kind: 'bad', title: 'Review failed', text: (e as Error).message }) }
  }
  return (
    <>
      <PageHeader title="Manual vs CNC comparison" sub="Transactions are paired by ID first, then conservatively by VIN and time. Ambiguous cases are flagged, never guessed."
        actions={<a className="btn" href={csvUrl('/compare/export.csv', { tolerance: tol || undefined, import_id: imp || undefined })} download>⬇ Export CSV</a>} />
      <FilterBar value={f} onChange={setF} fields={['date']} />
      <div className="card" style={{ padding: '12px 14px', marginBottom: 14 }}>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <Field label="Timestamp tolerance (s)"><input type="number" min={0} max={3600} placeholder={String(settings.data?.settings.compare_tolerance_sec ?? 120)} value={tol} onChange={(e) => setTol(e.target.value)} style={{ width: 110 }} /></Field>
          <Field label="CNC import"><select value={imp} onChange={(e) => setImp(e.target.value)}><option value="">All imports</option>{imports.data?.items.map((i) => <option key={i.id} value={i.id}>#{i.id} {i.filename}</option>)}</select></Field>
          <Field label="VIN"><input type="search" value={vin} onChange={(e) => setVin(e.target.value)} placeholder="Filter by VIN" /></Field>
        </div>
      </div>
      <ErrorBanner error={error} />
      {loading && !data ? <Loading height={300} /> : s && (
        <>
          {s.start_offset_hint && <div className="banner warn" style={{ marginBottom: 14 }}>⏱ {s.start_offset_hint.message}</div>}
          <div className="grid g-auto">
            <Kpi label="Manual transactions" value={s.total_manual} tone="blue" /><Kpi label="CNC transactions" value={s.total_cnc} tone="amber" />
            <Kpi label="Matched" value={s.matched} tone="green" /><Kpi label="Mismatched" value={s.mismatch} tone="red" />
            <Kpi label="Manual-only" value={s.manual_only} tone="blue" /><Kpi label="CNC-only" value={s.cnc_only} tone="amber" /><Kpi label="Review required" value={s.review_required} />
          </div>
          <div className="h-sec">Difference breakdown (mismatched pairs)</div>
          <div className="grid g-auto">
            <Kpi label="Timestamp differences" value={s.diff_counts.timestamp} tone="red" /><Kpi label="Duration differences" value={s.diff_counts.duration} tone="red" />
            <Kpi label="Status differences" value={s.diff_counts.status} tone="red" /><Kpi label="BP configuration differences" value={s.diff_counts.bp} tone="red" />
          </div>
          <div className="row" style={{ margin: '20px 0 12px' }}>{TABS.map(([k, l]) => <button key={k} className={`chip ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{l}</button>)}</div>
          {tab === 'tx' && (
            <Card>
              <div className="row" style={{ marginBottom: 12 }}>
                <button className={`chip ${cls === '' ? 'on' : ''}`} onClick={() => setCls('')}>All ({data!.rows.length})</button>
                {CLASSES.map((c) => <button key={c} className={`chip ${cls === c ? 'on' : ''}`} onClick={() => setCls(c)}>{c.replace('_', ' ')} ({data!.rows.filter((r) => r.classification === c).length})</button>)}
              </div>
              {!rows.length ? <Empty title="Nothing to show" text={s.total_cnc === 0 ? 'Import a CNC file to start comparing.' : 'No records match this filter.'} /> : (
                <div className="tbl-wrap" style={{ maxHeight: 560, overflowY: 'auto' }}><table>
                  <thead><tr><th>Result</th><th>VIN</th><th>Manual ID</th><th>CNC ID</th><th>Manual status</th><th>CNC status</th><th>Start</th><th>Difference</th></tr></thead>
                  <tbody>{rows.map((r) => (
                    <tr key={r.row_id} className="click" onClick={() => setSel(r.row_id)}>
                      <td><Badge status={r.classification} /></td><td className="mono">{r.vin}</td>
                      <td className="mono small">{r.manual?.txn_id ?? '—'}</td><td className="mono small">{r.cnc?.txn_id ?? (r.cnc ? `#${r.cnc.id}` : '—')}</td>
                      <td>{r.manual ? <Badge status={r.manual.status} nodot /> : <span className="dim">—</span>}</td><td>{r.cnc ? <Badge status={r.cnc.status} nodot /> : <span className="dim">—</span>}</td>
                      <td className="small">{fmtDateTime((r.manual ?? r.cnc)!.start)}</td>
                      <td className="small" style={{ maxWidth: 320 }}>{r.differences.find((d) => d.severity !== 'info')?.message ?? r.review_reason ?? (r.differences[0]?.message ?? <span className="dim">—</span>)}</td>
                    </tr>))}</tbody></table></div>)}
            </Card>)}
          {tab === 'vin' && <Card title="VIN-wise comparison"><Breakdown data={s.by_vin} label={(k) => k} /></Card>}
          {tab === 'date' && <Card title="Date-wise comparison"><Breakdown data={s.by_date} label={(k) => k} /></Card>}
          {tab === 'mode' && <Card title="Online / Offline comparison"><Breakdown data={s.by_mode} label={(k) => (k === 'UNKNOWN' ? 'CNC only (mode unknown)' : modeLabel(k))} /></Card>}
          {tab === 'type' && <Card title="Fleet / Retail comparison"><Breakdown data={s.by_vehicle_type} label={(k) => (k === 'UNKNOWN' ? 'Unknown' : typeLabel(k))} /></Card>}
        </>
      )}
      {row && <Inspector row={row} all={data!.rows} tol={data!.tolerance_sec} onClose={() => setSel(null)} onReview={review} />}
    </>
  )
}
