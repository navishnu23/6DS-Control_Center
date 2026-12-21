/**
 * Installable app (PWA): service worker registration, "update available" prompt, install button and the
 * online/offline state. The service worker (public/sw.js) caches only the app's own static files — never
 * /api data, the WebSocket or anything about vehicles, so nothing private is kept on the device and no swap
 * can be performed offline.
 */
import { useEffect, useState } from 'react'

let waiting: ServiceWorker | null = null
let updateRequested = false
const fire = (name: string) => window.dispatchEvent(new Event(name))

export function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return // needs HTTPS (or localhost)
  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' })
      const track = (w: ServiceWorker | null) => {
        if (!w) return
        w.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller) { waiting = w; fire('sixds:update-ready') }
        })
      }
      if (reg.waiting && navigator.serviceWorker.controller) { waiting = reg.waiting; fire('sixds:update-ready') }
      reg.addEventListener('updatefound', () => track(reg.installing))
      setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000) // look for a new version every 30 min
      // Reload only after the user pressed "Update now". On a first visit the worker also takes control
      // (clients.claim), and reloading then would wipe whatever the user was typing, e.g. the sign-in form.
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (updateRequested) { updateRequested = false; location.reload() } })
    } catch { /* the app works without it */ }
  })
}

// ---- install prompt (Android / Windows / desktop Chrome & Edge); iOS uses Share → Add to Home Screen
interface BIPEvent extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
let deferred: BIPEvent | null = null
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e as BIPEvent; fire('sixds:installable') })
  window.addEventListener('appinstalled', () => { deferred = null; fire('sixds:installable') })
}
const standalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

export function useOnline() {
  const [on, setOn] = useState(navigator.onLine)
  useEffect(() => {
    const a = () => setOn(true), b = () => setOn(false)
    window.addEventListener('online', a); window.addEventListener('offline', b)
    return () => { window.removeEventListener('online', a); window.removeEventListener('offline', b) }
  }, [])
  return on
}

/** Install button for the sidebar: native prompt where supported, instructions on iPhone/iPad. */
export function InstallButton() {
  const [can, setCan] = useState(!!deferred)
  const [hint, setHint] = useState(false)
  useEffect(() => {
    const h = () => setCan(!!deferred)
    window.addEventListener('sixds:installable', h)
    return () => window.removeEventListener('sixds:installable', h)
  }, [])
  if (standalone()) return null
  if (can) return <button className="btn sm install-btn" onClick={async () => { await deferred?.prompt(); deferred = null; setCan(false) }}>⤓ Install app</button>
  if (!isIOS()) return null
  return (
    <>
      <button className="btn sm install-btn" onClick={() => setHint(!hint)} aria-expanded={hint}>⤓ Install app</button>
      {hint && <div className="install-hint small">In Safari tap <b>Share</b> <span aria-hidden="true">⎋</span> then <b>Add to Home Screen</b>.</div>}
    </>
  )
}

/** Banners: offline / server unreachable, and "a new version is ready". */
export function AppBanners({ connected }: { connected: boolean }) {
  const online = useOnline()
  const [update, setUpdate] = useState(!!waiting)
  useEffect(() => {
    const h = () => setUpdate(true)
    window.addEventListener('sixds:update-ready', h)
    return () => window.removeEventListener('sixds:update-ready', h)
  }, [])
  // a short grace period so a normal page load does not flash "disconnected"
  const [grace, setGrace] = useState(true)
  useEffect(() => { const t = setTimeout(() => setGrace(false), 4000); return () => clearTimeout(t) }, [])
  const down = !online || (!connected && !grace)
  useEffect(() => { document.body.dataset.online = down ? '0' : '1' }, [down])
  return (
    <>
      {down && (
        <div className="net-banner" role="alert">
          <b>{online ? 'Disconnected from the 6DS server' : 'You are offline'}.</b>{' '}
          <span>Live updates are paused and swap operations are disabled until the connection returns. Nothing is changed while disconnected.</span>
        </div>
      )}
      {update && (
        <div className="update-toast" role="status">
          <span>A new version of 6DS Control Center is ready.</span>
          <button className="btn sm primary" onClick={() => { if (waiting) { updateRequested = true; waiting.postMessage('SKIP_WAITING') } else location.reload() }}>Update now</button>
          <button className="btn sm ghost" onClick={() => setUpdate(false)}>Later</button>
        </div>
      )}
    </>
  )
}
