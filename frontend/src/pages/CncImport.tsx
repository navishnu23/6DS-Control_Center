import { useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { api, ApiError } from '../api'
import { fmtDateTime } from '../format'
import { useData } from '../live'
import { Badge, Card, Drawer, Empty, ErrorBanner, Field, Kpi, Loading, PageHeader, useToast } from '../ui'

interface Preview {
  upload_id: string; filename: string; size: number; columns: string[]; total_rows: number; sample_rows: (string | number)[][]
  auto_mapping: Record<string, string | null>; missing_mandatory: string[]; fields: { key: string; label: string; mandatory: boolean }[]
  already_imported: { id: number; imported_at: string } | null; default_tz_offset_min: number
}
interface Issue { id: number; row_no: number | null; severity: string; issue_type: string; message: string; raw: string }
interface Imp {
  id: number; filename: string; imported_at: string; imported_by: string; status: string; total_rows: number; imported_rows: number
  duplicate_rows: number; rejected_rows: number; warning_rows: number; tz_offset_min: number; message: string | null; issues: Issue[]
  issue_counts: { issue_type: string; severity: string; n: number }[]
}

const STAGES = ['Uploading file', 'Reading structure', 'Validating records', 'Detecting duplicates', 'Storing CNC records']

function ImportProgress({ running }: { running: boolean }) {
  const [p, setP] = useState(4)
  useEffect(() => {
    if (!running) { setP(100); return }
    setP(4)
    const id = setInterval(() => setP((x) => Math.min(92, x + (92 - x) * 0.12)), 180)
    return () => clearInterval(id)
  }, [running])
  const stage = STAGES[Math.min(STAGES.length - 1, Math.floor((p / 100) * STAGES.length))]
  return (
    <div role="progressbar" aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100} aria-label="CNC import progress">
      <div className="row small" style={{ marginBottom: 6 }}><span>{running ? stage + '…' : 'Done'}</span><span className="mono right">{Math.round(p)}%</span></div>
      <div className="progress"><motion.i animate={{ width: `${p}%` }} transition={{ duration: 0.2 }} /></div>
    </div>
  )
}

export function IssueTable({ issues }: { issues: Issue[] }) {
  const [sev, setSev] = useState('')
  const rows = issues.filter((i) => !sev || i.severity === sev)
  if (!issues.length) return <div className="banner ok">✓ No validation issues.</div>
  return (
    <div className="stack">
      <div className="row">{['', 'ERROR', 'WARNING', 'DUPLICATE'].map((s) => <button key={s} className={`chip ${sev === s ? 'on' : ''}`} onClick={() => setSev(s)}>{s || 'All'} ({s ? issues.filter((i) => i.severity === s).length : issues.length})</button>)}</div>
      <div className="tbl-wrap" style={{ maxHeight: 320, overflowY: 'auto' }}><table>
        <thead><tr><th>Row</th><th>Severity</th><th>Issue</th><th>Detail</th></tr></thead>
        <tbody>{rows.map((i) => <tr key={i.id}><td className="mono">{i.row_no ?? '—'}</td>
          <td><Badge status={i.severity === 'ERROR' ? 'critical' : i.severity === 'WARNING' ? 'warning' : 'info'} label={i.severity} /></td>
          <td className="mono small">{i.issue_type}</td><td className="small">{i.message}</td></tr>)}</tbody></table></div>
    </div>
  )
}

export default function CncImport() {
  const toast = useToast()
  const [prev, setPrev] = useState<Preview | null>(null)
  const [map, setMap] = useState<Record<string, string>>({})
  const [tz, setTz] = useState(0); const [unit, setUnit] = useState('seconds'); const [dayfirst, setDayfirst] = useState(true)
  const [busy, setBusy] = useState<'upload' | 'import' | null>(null)
  const [err, setErr] = useState<ApiError | null>(null)
  const [result, setResult] = useState<Imp | null>(null)
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const hist = useData(() => api.get<{ items: Imp[] }>('/cnc/imports'), [])
  const [sel, setSel] = useState<number | null>(null)
  const detail = useData(() => (sel ? api.get<Imp>(`/cnc/imports/${sel}`) : Promise.resolve(null)), [sel])

  const pick = async (file: File | undefined) => {
    if (!file) return
    setErr(null); setResult(null); setPrev(null)
    if (!/\.(csv|xlsx)$/i.test(file.name)) { setErr(new ApiError(422, 'UNSUPPORTED_FILE', 'Only .xlsx and .csv files are supported.')); return }
    setBusy('upload')
    try {
      const p = await api.upload<Preview>('/cnc/preview', file)
      setPrev(p); setTz(p.default_tz_offset_min ?? 0)
      setMap(Object.fromEntries(Object.entries(p.auto_mapping).filter(([, v]) => v) as [string, string][]))
    } catch (e) { setErr(e as ApiError) } finally { setBusy(null) }
  }
  const missing = prev ? prev.fields.filter((f) => f.mandatory && !map[f.key]) : []
  const dupCols = Object.values(map).filter((v, i, a) => a.indexOf(v) !== i)

  const run = async () => {
    if (!prev) return
    setBusy('import'); setErr(null)
    try {
      const r = await api.post<Imp>('/cnc/import', { upload_id: prev.upload_id, mapping: map, tz_offset_min: tz, duration_unit: unit, dayfirst })
      setResult(r); setPrev(null); hist.reload()
      toast({ kind: r.status === 'FAILED' ? 'bad' : 'ok', title: r.status === 'FAILED' ? 'Import failed' : 'CNC import complete', text: `${r.imported_rows} of ${r.total_rows} records stored` })
    } catch (e) { setErr(e as ApiError) } finally { setBusy(null) }
  }

  return (
    <>
      <PageHeader title="CNC data import" sub="Import CNC exports (.xlsx / .csv). CNC records are stored separately and never alter manual transactions." />
      <ErrorBanner error={err} />
      {!prev && !result && (
        <Card>
          <div className={`drop ${over ? 'over' : ''}`} role="button" tabIndex={0} onClick={() => input.current?.click()} onKeyDown={(e) => e.key === 'Enter' && input.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); pick(e.dataTransfer.files[0]) }}>
            {busy === 'upload' ? <ImportProgress running /> : <><div style={{ fontSize: 28 }}>⇪</div><b style={{ display: 'block', color: 'var(--text)', margin: '6px 0 2px' }}>Drop a CNC file here or click to browse</b>Excel (.xlsx) or CSV · up to 20 MB</>}
            <input ref={input} type="file" accept=".csv,.xlsx" hidden data-testid="cnc-file" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = '' }} />
          </div>
        </Card>
      )}

      {prev && (
        <div className="stack">
          <Card title={`File: ${prev.filename}`} actions={<button className="btn sm" onClick={() => setPrev(null)}>Choose another file</button>}>
            <div className="row small muted"><span>{prev.total_rows.toLocaleString()} data rows</span><span>·</span><span>{prev.columns.length} columns</span><span>·</span><span>{(prev.size / 1024).toFixed(1)} KB</span></div>
            {prev.already_imported && <div className="banner warn" style={{ marginTop: 10 }}>This exact file was already imported on {fmtDateTime(prev.already_imported.imported_at)} (import #{prev.already_imported.id}). Re-importing will skip all rows as duplicates.</div>}
            <div className="tbl-wrap" style={{ marginTop: 12, maxHeight: 240 }}><table>
              <thead><tr>{prev.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
              <tbody>{prev.sample_rows.map((r, i) => <tr key={i}>{prev.columns.map((_, j) => <td key={j} className="small">{String(r[j] ?? '')}</td>)}</tr>)}</tbody></table></div>
          </Card>
          <Card title="Column mapping" actions={<span className="muted small">Columns were detected automatically — adjust if needed</span>}>
            <div className="grid g3">
              {prev.fields.map((f) => (
                <Field key={f.key} label={f.label} required={f.mandatory}>
                  <select value={map[f.key] ?? ''} aria-label={`Map ${f.label}`} onChange={(e) => setMap((m) => { const n = { ...m }; if (e.target.value) n[f.key] = e.target.value; else delete n[f.key]; return n })}
                    style={f.mandatory && !map[f.key] ? { borderColor: 'var(--red)' } : undefined}>
                    <option value="">— not mapped —</option>{prev.columns.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                  {prev.auto_mapping[f.key] && map[f.key] === prev.auto_mapping[f.key] && <span className="small" style={{ color: 'var(--green)' }}>auto-detected</span>}
                </Field>))}
            </div>
            {missing.length > 0 && <div className="banner err" style={{ marginTop: 12 }}>Mandatory fields not mapped: {missing.map((m) => m.label).join(', ')}</div>}
            {dupCols.length > 0 && <div className="banner err" style={{ marginTop: 12 }}>One column is mapped to more than one field: {[...new Set(dupCols)].join(', ')}</div>}
          </Card>
          <Card title="Interpretation options">
            <div className="grid g3">
              <Field label="CNC time zone (minutes east of UTC)" hint="Timestamps without a zone are read as CNC local time. IST = 330, UTC = 0."><input type="number" value={tz} min={-840} max={840} onChange={(e) => setTz(Number(e.target.value))} /></Field>
              <Field label="Duration unit"><select value={unit} onChange={(e) => setUnit(e.target.value)}><option value="seconds">Seconds</option><option value="minutes">Minutes</option><option value="milliseconds">Milliseconds</option></select></Field>
              <Field label="Ambiguous dates (01/02/2026)"><select value={dayfirst ? 'dmy' : 'mdy'} onChange={(e) => setDayfirst(e.target.value === 'dmy')}><option value="dmy">Day / Month / Year</option><option value="mdy">Month / Day / Year</option></select></Field>
            </div>
          </Card>
          {busy === 'import' && <Card><ImportProgress running /></Card>}
          <div className="row"><button className="btn primary w-only" disabled={busy !== null || missing.length > 0 || dupCols.length > 0} onClick={run}>Validate & import {prev.total_rows.toLocaleString()} rows</button></div>
        </div>
      )}

      {result && (
        <Card title="Import summary" actions={<button className="btn sm" onClick={() => setResult(null)}>Import another file</button>}>
          <div className="row" style={{ marginBottom: 12 }}><b>{result.filename}</b><Badge status={result.status === 'FAILED' ? 'MISMATCH' : result.status} label={result.status.replace(/_/g, ' ')} /></div>
          <div className="grid g-auto">
            <Kpi label="Rows in file" value={result.total_rows} tone="grey" /><Kpi label="Imported" value={result.imported_rows} tone="green" />
            <Kpi label="Duplicates skipped" value={result.duplicate_rows} tone="amber" /><Kpi label="Rejected (invalid)" value={result.rejected_rows} tone="red" /><Kpi label="Warnings" value={result.warning_rows} tone="amber" />
          </div>
          {result.message && <div className="banner err" style={{ marginTop: 12 }}>{result.message}</div>}
          <div className="h-sec">Validation details</div>
          <IssueTable issues={result.issues} />
          <div className="row" style={{ marginTop: 14 }}><a className="btn primary" href="#/cnc-compare">Compare with manual transactions →</a></div>
        </Card>
      )}

      <div className="h-sec">Import history</div>
      <Card>
        {hist.loading && !hist.data ? <Loading /> : !hist.data?.items.length ? <Empty title="No imports yet" /> : (
          <div className="tbl-wrap"><table>
            <thead><tr><th>#</th><th>File</th><th>Imported</th><th className="num">Records</th><th className="num">Duplicates</th><th className="num">Rejected</th><th>Status</th></tr></thead>
            <tbody>{hist.data.items.map((i) => <tr key={i.id} className="click" onClick={() => setSel(i.id)}>
              <td className="mono">{i.id}</td><td>{i.filename}</td><td>{fmtDateTime(i.imported_at)}</td><td className="num">{i.imported_rows} / {i.total_rows}</td>
              <td className="num">{i.duplicate_rows}</td><td className="num">{i.rejected_rows}</td><td><Badge status={i.status === 'FAILED' ? 'MISMATCH' : i.status} label={i.status.replace(/_/g, ' ')} /></td></tr>)}</tbody></table></div>)}
      </Card>
      <Drawer open={!!sel} onClose={() => setSel(null)}>
        {detail.data && <div className="stack"><h2 style={{ fontSize: 18 }}>Import #{detail.data.id} — {detail.data.filename}</h2>
          <div className="muted small">{fmtDateTime(detail.data.imported_at)} by {detail.data.imported_by} · CNC time zone {detail.data.tz_offset_min >= 0 ? '+' : ''}{detail.data.tz_offset_min} min</div>
          <div className="grid g3"><Kpi label="Imported" value={detail.data.imported_rows} tone="green" /><Kpi label="Duplicates" value={detail.data.duplicate_rows} tone="amber" /><Kpi label="Rejected" value={detail.data.rejected_rows} tone="red" /></div>
          <IssueTable issues={detail.data.issues} /></div>}
      </Drawer>
    </>
  )
}
