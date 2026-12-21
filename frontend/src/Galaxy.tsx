import { useEffect, useRef } from 'react'
import { useMotionPref } from './motion'

/**
 * Deep-space backdrop: three star depths on a 2D canvas plus CSS nebula clouds.
 * Deliberately not WebGL — it costs almost nothing, works on every machine and never competes with the 3D decks.
 * - ~26 fps cap, paused while the tab is hidden; a single still frame when motion is reduced.
 * - Parallax: eases sideways on navigation (`route` index) and follows the pointer very slightly.
 */
interface Star { x: number; y: number; r: number; a: number; tw: number; hue: number }
const LAYERS = [
  { n: 170, r: [0.35, 0.8], a: [0.25, 0.6], depth: 0.25, drift: 0.0025 },
  { n: 75, r: [0.6, 1.15], a: [0.4, 0.8], depth: 0.55, drift: 0.005 },
  { n: 22, r: [1.0, 1.7], a: [0.65, 1], depth: 1, drift: 0.009 },
]
const TINTS = ['255,255,255', '206,228,255', '170,236,248', '255,244,226']
const rnd = (a: number, b: number) => a + Math.random() * (b - a)

export function Galaxy({ route }: { route: number }) {
  const { reduce, galaxy } = useMotionPref()
  const ref = useRef<HTMLCanvasElement>(null)
  const routeRef = useRef(route); routeRef.current = route

  useEffect(() => {
    const cv = ref.current
    if (!cv || !galaxy) return
    const ctx = cv.getContext('2d')
    if (!ctx) return
    const layers: Star[][] = LAYERS.map((L) => Array.from({ length: L.n }, () => ({
      x: Math.random(), y: Math.random(), r: rnd(L.r[0], L.r[1]), a: rnd(L.a[0], L.a[1]), tw: rnd(0.4, 1.6), hue: Math.floor(Math.random() * TINTS.length),
    })))
    let w = 0, h = 0, dpr = 1
    const size = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 1.5)
      w = window.innerWidth; h = window.innerHeight
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr)
      cv.style.width = w + 'px'; cv.style.height = h + 'px'
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    size()
    let px = 0, py = 0, tx = 0, ty = 0, time = 0, last = 0, raf = 0
    const draw = (animate: boolean) => {
      ctx.clearRect(0, 0, w, h)
      const nav = routeRef.current * 46
      layers.forEach((stars, li) => {
        const L = LAYERS[li]
        const ox = (-(nav + px * 14) * L.depth) - time * L.drift * w
        const oy = -py * 9 * L.depth
        for (const s of stars) {
          let x = (s.x * w + ox) % w; if (x < 0) x += w
          let y = (s.y * h + oy) % h; if (y < 0) y += h
          const tw = animate && li > 0 ? 0.72 + 0.28 * Math.sin(time * s.tw * 1.7 + s.x * 40) : 1
          ctx.globalAlpha = s.a * tw
          ctx.fillStyle = `rgb(${TINTS[s.hue]})`
          ctx.beginPath(); ctx.arc(x, y, s.r, 0, Math.PI * 2); ctx.fill()
          if (li === 2) { // soft halo on the nearest stars
            ctx.globalAlpha = s.a * tw * 0.12
            ctx.beginPath(); ctx.arc(x, y, s.r * 3.2, 0, Math.PI * 2); ctx.fill()
          }
        }
      })
      ctx.globalAlpha = 1
    }
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop)
      if (t - last < 38) return            // ~26 fps is plenty for drifting stars
      const dt = last ? Math.min(0.1, (t - last) / 1000) : 0.016
      last = t
      time += dt
      px += (tx - px) * Math.min(1, dt * 2.2); py += (ty - py) * Math.min(1, dt * 2.2)
      draw(true)
    }
    const start = () => { if (!raf && !reduce && !document.hidden) { last = 0; raf = requestAnimationFrame(loop) } }
    const stop = () => { cancelAnimationFrame(raf); raf = 0 }
    const onMove = (e: PointerEvent) => { tx = e.clientX / w - 0.5; ty = e.clientY / h - 0.5 }
    const onVis = () => (document.hidden ? stop() : start())
    const onResize = () => { size(); draw(!reduce) }
    window.addEventListener('pointermove', onMove, { passive: true })
    window.addEventListener('resize', onResize)
    document.addEventListener('visibilitychange', onVis)
    draw(false)
    start()
    return () => { stop(); window.removeEventListener('pointermove', onMove); window.removeEventListener('resize', onResize); document.removeEventListener('visibilitychange', onVis) }
  }, [reduce, galaxy])

  // static mode: redraw once when the route changes so the parallax still shifts
  useEffect(() => { if (reduce) window.dispatchEvent(new Event('resize')) }, [route, reduce])

  return (
    <div className={`galaxy ${galaxy ? '' : 'off'}`} aria-hidden="true" style={{ '--nav': route } as React.CSSProperties}>
      <div className="neb n1" /><div className="neb n2" /><div className="neb n3" />
      {galaxy && <canvas ref={ref} />}
      <div className="vignette" />
    </div>
  )
}
