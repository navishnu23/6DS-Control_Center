import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api, ApiError } from './api'

type Listener = (msg: { type: string; [k: string]: unknown }) => void
interface LiveCtx {
  connected: boolean
  offsetMs: number
  subscribe: (fn: Listener) => () => void
  lastError: string | null
}
const Ctx = createContext<LiveCtx>({ connected: false, offsetMs: 0, subscribe: () => () => {}, lastError: null })

export function LiveProvider({ children }: { children: ReactNode }) {
  const [connected, setConnected] = useState(false)
  const [offsetMs, setOffset] = useState(0)
  const listeners = useRef(new Set<Listener>())

  const syncClock = useCallback(async () => {
    try {
      const t0 = performance.now()
      const r = await api.get<{ server_now: string }>('/time')
      const rtt = performance.now() - t0
      setOffset(Date.parse(r.server_now) + rtt / 2 - Date.now())
    } catch { /* keep previous offset */ }
  }, [])

  useEffect(() => {
    syncClock()
    const id = setInterval(syncClock, 30000)
    return () => clearInterval(id)
  }, [syncClock])

  useEffect(() => {
    let ws: WebSocket | null = null
    let stop = false
    let retry = 0
    let timer: ReturnType<typeof setTimeout>
    let ping: ReturnType<typeof setInterval>
    const open = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws'
      ws = new WebSocket(`${proto}://${location.host}/ws`)
      ws.onopen = () => {
        retry = 0
        setConnected(true)
        syncClock()
        listeners.current.forEach((l) => l({ type: 'reconnected' }))
        ping = setInterval(() => ws?.readyState === 1 && ws.send('ping'), 20000)
      }
      ws.onmessage = (e) => {
        try {
          const m = JSON.parse(e.data)
          if (m.type !== 'tick') listeners.current.forEach((l) => l(m))
        } catch { /* ignore */ }
      }
      ws.onclose = () => {
        setConnected(false)
        clearInterval(ping)
        if (!stop) timer = setTimeout(open, Math.min(5000, 500 * 2 ** retry++))
      }
      ws.onerror = () => ws?.close()
    }
    open()
    return () => { stop = true; clearTimeout(timer); clearInterval(ping); ws?.close() }
  }, [syncClock])

  const subscribe = useCallback((fn: Listener) => { listeners.current.add(fn); return () => { listeners.current.delete(fn) } }, [])
  const value = useMemo(() => ({ connected, offsetMs, subscribe, lastError: null }), [connected, offsetMs, subscribe])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export const useLive = () => useContext(Ctx)

/** Server-synchronised "now" in epoch ms, ticking every `interval` ms. */
export function useNow(interval = 250): number {
  const { offsetMs } = useLive()
  const [now, setNow] = useState(() => Date.now() + offsetMs)
  useEffect(() => {
    setNow(Date.now() + offsetMs)
    const id = setInterval(() => setNow(Date.now() + offsetMs), interval)
    return () => clearInterval(id)
  }, [interval, offsetMs])
  return now
}

/**
 * Fetch + auto refresh. Reloads on websocket events (debounced) and on a slow poll as a safety net,
 * so the UI converges to the server's state even if a socket message is missed.
 */
export function useData<T>(fetcher: () => Promise<T>, deps: unknown[], opts: { poll?: number; live?: boolean } = {}) {
  const { subscribe } = useLive()
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [loading, setLoading] = useState(true)
  const seq = useRef(0)
  const fetchRef = useRef(fetcher)
  fetchRef.current = fetcher

  const load = useCallback(async (silent = false) => {
    const my = ++seq.current
    if (!silent) setLoading(true)
    try {
      const r = await fetchRef.current()
      if (my === seq.current) { setData(r); setError(null) }
    } catch (e) {
      if (my === seq.current) setError(e instanceof ApiError ? e : new ApiError(0, 'ERROR', String(e)))
    } finally {
      if (my === seq.current) setLoading(false)
    }
  }, [])

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(false) }, deps)
  useEffect(() => {
    if (opts.live === false) return
    let t: ReturnType<typeof setTimeout>
    const off = subscribe(() => { clearTimeout(t); t = setTimeout(() => load(true), 120) })
    const poll = setInterval(() => load(true), opts.poll ?? 15000)
    return () => { off(); clearInterval(poll); clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subscribe, load, opts.poll, opts.live])

  return { data, error, loading, reload: () => load(true) }
}
