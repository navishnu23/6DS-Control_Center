import { useState } from 'react'
import { api, csvUrl, tzOffsetMin, type Swap } from '../api'
import { useData } from '../live'
import { Card, emptyFilters, ErrorBanner, FilterBar, Loading, PageHeader, toParams } from '../ui'
import { SwapDrawer, SwapTable } from './shared'

const PAGE = 50
export default function History() {
  const [f, setF] = useState(emptyFilters)
  const [page, setPage] = useState(0)
  const [sel, setSel] = useState<Swap | null>(null)
  const params = { ...toParams(f), limit: PAGE, offset: page * PAGE }
  const { data, error, loading } = useData(() => api.get<{ total: number; items: Swap[] }>('/swaps', params), [JSON.stringify(params)])
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE)) : 1
  return (
    <>
      <PageHeader title="Swap history" sub="Complete, immutable transaction record. Click a row for full details."
        actions={<><a className="btn" href={csvUrl('/swaps/export.xlsx', { ...toParams(f), tz: tzOffsetMin() })} download data-testid="export-xlsx">⬇ Excel (step times)</a><a className="btn" href={csvUrl('/swaps/export.csv', toParams(f))} download>⬇ CSV</a></>} />
      <FilterBar value={f} onChange={(x) => { setF(x); setPage(0) }} fields={['date', 'mode', 'type', 'bp', 'vin', 'station', 'session', 'status']} />
      <ErrorBanner error={error} />
      <Card title={`${data?.total ?? 0} transactions`}>
        {loading && !data ? <Loading height={260} /> : <SwapTable items={data?.items ?? []} onRow={setSel} />}
        {data && data.total > PAGE && (
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn sm" disabled={page === 0} onClick={() => setPage(page - 1)}>← Prev</button>
            <span className="muted small">Page {page + 1} of {pages}</span>
            <button className="btn sm" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next →</button>
          </div>)}
      </Card>
      <SwapDrawer swap={sel} onClose={() => setSel(null)} />
    </>
  )
}
