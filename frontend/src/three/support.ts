/**
 * WebGL capability check, done without three.js so an unsupported or software-only GPU never logs a console error.
 * `failIfMajorPerformanceCaveat` rejects software rasterisers: on such machines the 2D fallback is faster and kinder.
 */
let cached: boolean | null = null

export function hasWebGL(): boolean {
  if (cached !== null) return cached
  try {
    const c = document.createElement('canvas')
    const attrs = { failIfMajorPerformanceCaveat: true } as WebGLContextAttributes
    const gl = (c.getContext('webgl2', attrs) || c.getContext('webgl', attrs)) as WebGLRenderingContext | null
    cached = !!gl
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
  } catch {
    cached = false
  }
  return cached
}

/**
 * Graphics quality. "low" (phones, tablets, low-memory or few-core machines, data saver): lower resolution,
 * no anti-aliasing, no shadows — the same information, smoother on mid-range Android. Settings can force either.
 */
export type GfxPref = 'auto' | 'high' | 'low'
export const getGfxPref = (): GfxPref => (localStorage.getItem('sixds.gfx') as GfxPref) || 'auto'
export const setGfxPref = (p: GfxPref) => localStorage.setItem('sixds.gfx', p)
export function gfxTier(): 'high' | 'low' {
  const pref = getGfxPref()
  if (pref !== 'auto') return pref
  const nav = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } }
  const touchSmall = window.matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820
  if (touchSmall || nav.connection?.saveData) return 'low'
  if ((nav.deviceMemory ?? 8) <= 4 || (nav.hardwareConcurrency ?? 8) <= 4) return 'low'
  return 'high'
}

/** Everything a scene module exposes to the React stage. */
export interface PickInfo { id: string; title: string; lines: string[]; tone: string }
export interface SceneHandle {
  /** Push new data; the scene eases towards it. */
  update(data: unknown): void
  resize(w: number, h: number): void
  /** Advance and draw one frame. `dt` in seconds. Returns true while something is still moving (used in reduced motion). */
  frame(dt: number, animate: boolean): boolean
  /** Normalised device coords (-1..1). Returns what is under the pointer, if anything. */
  pick(x: number, y: number): PickInfo | null
  /** Smooth camera move to an object id, or back to the overview with null. */
  focus(id: string | null): void
  /** Parallax hint from the pointer, -1..1. */
  lean(x: number, y: number): void
  /** Optional manual camera orbit from a mouse drag (pixels). */
  drag?(dx: number, dy: number): void
  /** Optional camera pan from a right/Shift drag (pixels). */
  pan?(dx: number, dy: number): void
  /** Optional camera zoom: distance factor (<1 closer), about a screen point (normalised -1..1) when given. */
  zoom?(factor: number, x?: number, y?: number): void
  dispose(): void
}
export interface SceneOptions { canvas: HTMLCanvasElement; serverOffsetMs: () => number; onStatus?: (s: unknown) => void }
export type SceneFactory = (opts: SceneOptions) => SceneHandle
