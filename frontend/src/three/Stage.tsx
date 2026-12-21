import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useLive } from '../live'
import { useMotionPref } from '../motion'
import { hasWebGL, type PickInfo, type SceneFactory, type SceneHandle } from './support'

/**
 * Hosts one three.js scene inside the page.
 * - The scene module (and three.js itself) is loaded lazily, in its own chunk, only when 3D can actually run.
 * - Renders only while on screen and the tab is visible; in reduced-motion mode it draws on demand (static).
 * - Without WebGL, or with 3D switched off in Settings, the static `fallback` is shown instead.
 * - Never blocks operations: it sits beside the controls, never in front of them.
 */
export function Stage({ load, data, fallback, height, label, onSelect, onStatus, focusId, className = '' }: {
  load: () => Promise<{ create: SceneFactory }>
  data: unknown
  fallback: ReactNode
  height: number | string
  label: string
  onSelect?: (id: string | null) => void
  /** status reports from the scene (e.g. the swap simulation) */
  onStatus?: (s: unknown) => void
  focusId?: string | null
  className?: string
}) {
  const { reduce, three } = useMotionPref()
  const { offsetMs } = useLive()
  const can = three && hasWebGL()
  const host = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const scene = useRef<SceneHandle | null>(null)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [tip, setTip] = useState<(PickInfo & { x: number; y: number }) | null>(null)
  const offset = useRef(offsetMs); offset.current = offsetMs
  const dataRef = useRef(data); dataRef.current = data
  const reduceRef = useRef(reduce); reduceRef.current = reduce
  const kick = useRef<() => void>(() => {})
  const selectRef = useRef(onSelect); selectRef.current = onSelect
  const statusRef = useRef(onStatus); statusRef.current = onStatus
  const drag = useRef<{ x: number; y: number; moved: boolean; pan: boolean } | null>(null)
  const dragged = useRef(false)
  // touch: one finger orbits (sideways; vertical swipes still scroll the page), two fingers pinch-zoom and pan
  const touches = useRef(new Map<number, { x: number; y: number }>())
  const pinch = useRef<{ d: number; mx: number; my: number } | null>(null)
  const [interactive, setInteractive] = useState(false)
  // the wheel zooms only once the user has clicked into the scene (page scrolling is never hijacked); leaving ends it
  const engaged = useRef(false)
  useEffect(() => {
    const el = host.current
    if (!el || !ready) return
    const onWheel = (e: WheelEvent) => {
      const s = scene.current
      if (!engaged.current || !s?.zoom) return
      e.preventDefault()
      // zoom towards the point under the cursor; one wheel notch ≈ 15 %, trackpads scroll in small steps
      const r = el.getBoundingClientRect()
      const x = ((e.clientX - r.left) / r.width) * 2 - 1, y = -((e.clientY - r.top) / r.height) * 2 + 1
      const dy = Math.max(-240, Math.min(240, e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY))
      s.zoom(Math.pow(1.0014, dy), x, y); kick.current()
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [ready])

  // create / dispose the scene
  useEffect(() => {
    if (!can || !canvas.current || !host.current) return
    let alive = true
    let raf = 0, last = 0, visible = true, onScreen = true, settleUntil = 0
    let ro: ResizeObserver | null = null, io: IntersectionObserver | null = null
    const el = host.current
    const loop = (t: number) => {
      raf = 0
      const s = scene.current
      if (!s || !alive) return
      const dt = last ? Math.min(0.05, (t - last) / 1000) : 0.016
      last = t
      const animate = !reduceRef.current
      const moving = s.frame(dt, animate)
      // keep going while visible and animating; in reduced motion only until transitions settle
      if (visible && onScreen && (animate || moving || t < settleUntil)) raf = requestAnimationFrame(loop)
      else last = 0
    }
    kick.current = () => { if (!raf && alive) { settleUntil = performance.now() + 400; raf = requestAnimationFrame(loop) } }
    load().then(({ create }) => {
      if (!alive || !canvas.current) return
      try {
        scene.current = create({ canvas: canvas.current, serverOffsetMs: () => offset.current, onStatus: (st) => statusRef.current?.(st) })
      } catch {
        setFailed(true); return
      }
      const r = el.getBoundingClientRect()
      scene.current.resize(r.width, r.height)
      scene.current.update(dataRef.current)
      ro = new ResizeObserver(([e]) => { scene.current?.resize(e.contentRect.width, e.contentRect.height); kick.current() })
      ro.observe(el)
      io = new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; if (onScreen) kick.current() })
      io.observe(el)
      setInteractive(!!scene.current.drag)
      setReady(true)
      kick.current()
    }).catch(() => alive && setFailed(true))
    const vis = () => { visible = !document.hidden; if (visible) kick.current() }
    document.addEventListener('visibilitychange', vis)
    return () => {
      alive = false
      if (raf) cancelAnimationFrame(raf)
      document.removeEventListener('visibilitychange', vis)
      ro?.disconnect(); io?.disconnect()
      scene.current?.dispose(); scene.current = null
    }
  }, [can, load])

  useEffect(() => { if (ready) { scene.current?.update(data); kick.current() } }, [data, ready])
  useEffect(() => {
    if (!ready) return
    kick.current()
    if (!reduce) return
    // static mode: one redraw per second keeps time-based readouts (cooldown arcs) truthful without animating
    const id = setInterval(() => kick.current(), 1000)
    return () => clearInterval(id)
  }, [reduce, ready])
  useEffect(() => { if (ready && focusId !== undefined) { scene.current?.focus(focusId); kick.current() } }, [focusId, ready])

  if (!can || failed) return <div className={`stage stage-fallback ${className}`}>{fallback}</div>

  const ndc = (e: { clientX: number; clientY: number }) => {
    const r = host.current!.getBoundingClientRect()
    return { x: ((e.clientX - r.left) / r.width) * 2 - 1, y: -((e.clientY - r.top) / r.height) * 2 + 1, px: e.clientX - r.left, py: e.clientY - r.top }
  }
  const pinchOf = () => {
    const [a, b] = [...touches.current.values()]
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }
  }
  const touchEnd = (id: number) => {
    touches.current.delete(id)
    if (touches.current.size < 2) pinch.current = null
    const rest = [...touches.current.values()][0]
    // lifting one finger of a pinch continues as a one-finger orbit from where the other finger is (no jump)
    drag.current = rest ? { x: rest.x, y: rest.y, moved: true, pan: false } : null
  }
  return (
    <div ref={host} className={`stage ${ready ? 'ready' : ''} ${interactive ? 'touch-3d' : ''} ${className}`} role="img" aria-label={label}
      onPointerDown={(e) => {
        if (e.pointerType === 'touch') {
          if (!scene.current?.drag) return
          touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
          if (touches.current.size === 1) { drag.current = { x: e.clientX, y: e.clientY, moved: false, pan: false }; dragged.current = false }
          else if (touches.current.size === 2) { drag.current = null; pinch.current = pinchOf() }
          return
        }
        if (e.pointerType !== 'mouse' || !scene.current?.drag) return
        engaged.current = true
        const pan = e.button === 2 || (e.button === 0 && e.shiftKey)
        if (e.button !== 0 && !pan) return
        drag.current = { x: e.clientX, y: e.clientY, moved: false, pan }; dragged.current = false
      }}
      onContextMenu={(e) => { if (scene.current?.pan) e.preventDefault() }}
      onPointerUp={(e) => {
        if (drag.current?.moved || pinch.current) dragged.current = true
        if (e.pointerType === 'touch') { touchEnd(e.pointerId); return }
        drag.current = null
      }}
      onPointerCancel={(e) => { if (e.pointerType === 'touch') touchEnd(e.pointerId); else drag.current = null }}
      onPointerMove={(e) => {
        const s = scene.current; if (!s) return
        if (e.pointerType === 'touch') {
          if (!touches.current.has(e.pointerId)) return
          touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
          if (touches.current.size >= 2 && pinch.current) {
            const p = pinchOf(), was = pinch.current
            const r = host.current!.getBoundingClientRect()
            const nx = ((p.mx - r.left) / r.width) * 2 - 1, ny = -((p.my - r.top) / r.height) * 2 + 1
            s.zoom?.(Math.max(0.5, Math.min(2, was.d / p.d)), nx, ny)   // fingers apart → closer
            s.pan?.(p.mx - was.mx, p.my - was.my)
            pinch.current = p; dragged.current = true; setTip(null); kick.current()
            return
          }
          const d = drag.current
          if (d) {
            const dx = e.clientX - d.x, dy = e.clientY - d.y
            if (d.moved || Math.abs(dx) + Math.abs(dy) > 6) {
              d.moved = true; d.x = e.clientX; d.y = e.clientY
              s.drag?.(dx, dy); dragged.current = true; setTip(null); kick.current()
            }
          }
          return
        }
        const d = drag.current
        if (d && (e.buttons & (d.pan ? 3 : 1))) {
          const dx = e.clientX - d.x, dy = e.clientY - d.y
          if (d.moved || Math.abs(dx) + Math.abs(dy) > 4) {
            d.moved = true; d.x = e.clientX; d.y = e.clientY
            if (d.pan) s.pan?.(dx, dy); else s.drag?.(dx, dy)
            setTip(null); kick.current(); return
          }
        }
        const p = ndc(e)
        s.lean(p.x, p.y)
        const hit = s.pick(p.x, p.y)
        setTip(hit ? { ...hit, x: p.px, y: p.py } : null)
        kick.current()
      }}
      onPointerLeave={(e) => { if (e.pointerType === 'touch') return; drag.current = null; engaged.current = false; setTip(null); scene.current?.lean(0, 0); kick.current() }}
      onClick={(e) => {
        const s = scene.current; if (!s) return
        if (dragged.current) { dragged.current = false; return }
        const p = ndc(e)
        const hit = s.pick(p.x, p.y)
        // touch has no hover: a tap also shows the details card for what was tapped
        if ((e.nativeEvent as PointerEvent).pointerType === 'touch') setTip(hit ? { ...hit, x: p.px, y: p.py } : null)
        selectRef.current?.(hit?.id ?? null)
        kick.current()
      }}
      style={{ height, cursor: tip ? 'pointer' : 'default' }}>
      <canvas ref={canvas} />
      {!ready && <div className="stage-loading"><span className="spin" /></div>}
      <AnimatePresence>
        {tip && (
          <motion.div className={`stage-tip t-${tip.tone}`} style={{ left: tip.x, top: tip.y }}
            initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }}>
            <b>{tip.title}</b>
            {tip.lines.map((l) => <span key={l}>{l}</span>)}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
