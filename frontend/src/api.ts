export class ApiError extends Error {
  status: number
  code: string
  extra: Record<string, unknown>
  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.code = code
    this.extra = extra
  }
}

export const getActor = () => localStorage.getItem('sixds.actor') || 'engineer'
export const tzOffsetMin = () => -new Date().getTimezoneOffset()

type Params = Record<string, string | number | boolean | null | undefined>
const qs = (p?: Params) => {
  if (!p) return ''
  const s = new URLSearchParams()
  for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== null && v !== '') s.set(k, String(v))
  const t = s.toString()
  return t ? '?' + t : ''
}

async function request<T>(method: string, path: string, body?: unknown, params?: Params, form?: FormData): Promise<T> {
  const headers: Record<string, string> = { 'X-Actor': getActor() }
  let payload: BodyInit | undefined
  if (form) payload = form
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  // never queue or replay a write while offline: swap operations need the live server (nothing is cached)
  if (method !== 'GET' && typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new ApiError(0, 'OFFLINE', 'You are offline. Swap operations and other changes are disabled until the connection returns.')
  }
  let res: Response
  try {
    res = await fetch('/api' + path + qs(params), { method, headers, body: payload, credentials: 'same-origin', cache: 'no-store' })
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach the 6DS server. Check your connection; nothing was changed.')
  }
  if (res.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event('sixds:signed-out'))
  const text = await res.text()
  let data: any = null
  try { data = text ? JSON.parse(text) : null } catch { /* non-JSON */ }
  if (!res.ok) {
    const d = data?.detail
    if (d && typeof d === 'object' && !Array.isArray(d)) {
      const { code, message, ...extra } = d
      throw new ApiError(res.status, code || 'ERROR', message || `Request failed (${res.status})`, extra)
    }
    throw new ApiError(res.status, 'ERROR', typeof d === 'string' ? d : `Request failed (${res.status})`)
  }
  return data as T
}

export const api = {
  get: <T,>(p: string, params?: Params) => request<T>('GET', p, undefined, params),
  post: <T,>(p: string, body?: unknown) => request<T>('POST', p, body ?? {}),
  put: <T,>(p: string, body: unknown) => request<T>('PUT', p, body),
  patch: <T,>(p: string, body: unknown) => request<T>('PATCH', p, body),
  upload: <T,>(p: string, file: File) => { const f = new FormData(); f.append('file', file); return request<T>('POST', p, undefined, undefined, f) },
}

export const csvUrl = (path: string, params?: Params) => '/api' + path + qs(params)

// ---------------------------------------------------------------- types
export type VType = 'FLEET' | 'RETAIL'
export type Mode = 'ONLINE' | 'OFFLINE'
export type VStatus = 'AVAILABLE' | 'IN_PROGRESS' | 'COOLDOWN' | 'FAILED' | 'INACTIVE'
export type SwapStatus = 'IN_PROGRESS' | 'AWAITING_RESULT' | 'SUCCESS' | 'FAILED' | 'VOIDED'

export interface SwapStep {
  key: string; label: string; done: boolean; ts: string | null; kind: 'step' | 'complete' | 'fail'
  since_start_sec: number | null; since_prev_sec: number | null
}
export interface Swap {
  txn_id: string; external_txn_id: string | null; vin: string; vehicle_type: VType; swap_mode: Mode; bp_config: number
  station: string | null; session_id: number; session_code?: string; start_ts: string; end_ts: string | null
  duration_sec: number | null; status: SwapStatus; failure_category: string | null; failure_reason: string | null
  error_code: string | null; failure_description: string | null; remarks: string | null; void_reason: string | null
  steps?: SwapStep[]; next_step?: string | null; steps_ready_to_complete?: boolean
}
export interface LastSwap {
  txn_id: string; start_ts: string; end_ts: string | null; duration_sec: number | null; status: SwapStatus
  swap_mode: Mode; bp_config: number; vehicle_type: VType; station: string | null
  failure_category: string | null; failure_reason: string | null; error_code: string | null
}
export interface Vehicle {
  vin: string; label: string | null; vehicle_type: VType; swap_mode: Mode; bp_config: number; active: boolean
  status: VStatus; awaiting_result: boolean; cooldown_active: boolean; cooldown_until: string | null
  cooldown_remaining_sec: number; next_swap_allowed_at: string | null; server_now: string
  current_swap: (Pick<Swap, 'txn_id' | 'start_ts' | 'end_ts' | 'duration_sec' | 'status' | 'swap_mode' | 'bp_config' | 'vehicle_type' | 'station' | 'session_id' | 'steps' | 'next_step' | 'steps_ready_to_complete'>) | null
  last_swap: LastSwap | null; attempts: number; successes: number; failures: number
  display_mode: Mode; display_bp: number; display_type: VType; failure_history?: Swap[]
}
export interface Session {
  id: number; session_code: string; testing_date: string; engineer: string; scope: string; vehicle_list: string[]
  bp_configs: number[]; swap_modes: Mode[]; remarks: string | null; status: 'OPEN' | 'CLOSED'; created_at: string
  closed_at: string | null; swaps?: Swap[]
  stats: { attempts: number; successes: number; failures: number; open: number; voided: number; success_rate: number | null; avg_duration_sec: number | null }
}
export interface TLEvent {
  vin: string; txn_id: string; session_id: number; kind: string; label: string; ts: string; detail: string
  projected: boolean; tone: string; mode: Mode; bp: number
}
export interface Filters {
  date_from?: string; date_to?: string; mode?: string; vehicle_type?: string; bp?: string; vin?: string
  station?: string; session_id?: string; status?: string
}

export const FAILURE_CATEGORIES: { value: string; label: string }[] = [
  { value: 'PURPOSEFUL', label: 'Purposeful Failure' },
  { value: 'UNEXPECTED_TECHNICAL', label: 'Unexpected Technical Failure' },
  { value: 'HARDWARE', label: 'Hardware Failure' },
  { value: 'COMMUNICATION', label: 'Communication Failure' },
  { value: 'OPERATIONAL', label: 'Operational Failure' },
  { value: 'OTHER', label: 'Other' },
]
export const catLabel = (v: string | null) => FAILURE_CATEGORIES.find((c) => c.value === v)?.label ?? v ?? '—'
