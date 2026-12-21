import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { MotionConfig } from 'framer-motion'

interface Pref {
  reduce: boolean; override: boolean; setOverride: (v: boolean) => void
  /** 3D visualisations enabled (user preference; WebGL support is checked separately). */
  three: boolean; setThree: (v: boolean) => void
  /** Animated galaxy backdrop. */
  galaxy: boolean; setGalaxy: (v: boolean) => void
}
const Ctx = createContext<Pref>({ reduce: false, override: false, setOverride: () => {}, three: true, setThree: () => {}, galaxy: true, setGalaxy: () => {} })

/** Motion design tokens shared by every animated surface, so the whole app moves with one rhythm. */
export const EASE = [0.22, 1, 0.36, 1] as const
export const DUR = { fast: 0.16, base: 0.24, slow: 0.42 }
/** Natural spring used for layout, navigation and entrance motion. */
export const SPRING = { type: 'spring', stiffness: 380, damping: 34, mass: 0.8 } as const
export const SPRING_SOFT = { type: 'spring', stiffness: 220, damping: 28, mass: 0.9 } as const

const stored = (k: string, def: boolean) => { const v = localStorage.getItem(k); return v === null ? def : v === '1' }

/** Reduced-motion: honours the OS setting and an explicit in-app override. */
export function MotionProvider({ children }: { children: ReactNode }) {
  const [os, setOs] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [override, setOv] = useState(() => stored('sixds.reduceMotion', false))
  const [three, setTh] = useState(() => stored('sixds.three', true))
  const [galaxy, setGx] = useState(() => stored('sixds.galaxy', true))
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const h = () => setOs(mq.matches)
    mq.addEventListener('change', h)
    return () => mq.removeEventListener('change', h)
  }, [])
  const reduce = os || override
  useEffect(() => { document.documentElement.classList.toggle('reduce-motion', reduce) }, [reduce])
  const save = (k: string, v: boolean) => localStorage.setItem(k, v ? '1' : '0')
  const setOverride = (v: boolean) => { save('sixds.reduceMotion', v); setOv(v) }
  const setThree = (v: boolean) => { save('sixds.three', v); setTh(v) }
  const setGalaxy = (v: boolean) => { save('sixds.galaxy', v); setGx(v) }
  return (
    <Ctx.Provider value={{ reduce, override, setOverride, three, setThree, galaxy, setGalaxy }}>
      <MotionConfig reducedMotion={reduce ? 'always' : 'never'}>{children}</MotionConfig>
    </Ctx.Provider>
  )
}
export const useMotionPref = () => useContext(Ctx)
