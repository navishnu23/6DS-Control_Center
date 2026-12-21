/** Liquid-glass pointer light: one passive listener moves a soft specular highlight across the glass surface
 *  under the pointer (cards, tiles, buttons) via the CSS vars --mx / --my and the `lit` class.
 *  Purely visual: no layout work, throttled to one update per frame, off for touch and reduced motion. */
const SEL = '.card, .fs-tile, .cs-cell, .btn, .es'

export function installLiquid(): () => void {
  if (typeof window === 'undefined' || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return () => {}
  let cur: HTMLElement | null = null
  let raf = 0
  let last: PointerEvent | null = null

  const clear = () => { cur?.classList.remove('lit'); cur = null }
  const apply = () => {
    raf = 0
    const e = last
    if (!e) return
    if (document.documentElement.classList.contains('reduce-motion')) { clear(); return }
    const el = (e.target instanceof Element ? e.target.closest(SEL) : null) as HTMLElement | null
    if (el !== cur) { clear(); cur = el; el?.classList.add('lit') }
    if (!el) return
    const r = el.getBoundingClientRect()
    el.style.setProperty('--mx', `${e.clientX - r.left}px`)
    el.style.setProperty('--my', `${e.clientY - r.top}px`)
  }
  const move = (e: PointerEvent) => { last = e; if (!raf) raf = requestAnimationFrame(apply) }
  const leave = () => { last = null; clear() }

  window.addEventListener('pointermove', move, { passive: true })
  document.addEventListener('pointerleave', leave)
  window.addEventListener('blur', leave)
  return () => {
    window.removeEventListener('pointermove', move)
    document.removeEventListener('pointerleave', leave)
    window.removeEventListener('blur', leave)
    if (raf) cancelAnimationFrame(raf)
    clear()
  }
}
