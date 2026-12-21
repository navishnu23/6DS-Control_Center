import { lazy, Suspense, useEffect, useState, type ComponentType } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { fmtTime } from './format'
import { useLive, useNow } from './live'
import { ChangePassword, useAuth, type Role } from './auth'
import { Icon } from './icons'
import { AppBanners, InstallButton } from './pwa'
import { Modal } from './ui'
import { SPRING, SPRING_SOFT } from './motion'
import { Galaxy } from './Galaxy'
import { installLiquid } from './liquid'

const Overview = lazy(() => import('./pages/Overview'))
const Monitor = lazy(() => import('./pages/Monitor'))
const Vehicles = lazy(() => import('./pages/Vehicles'))
const ManualSwap = lazy(() => import('./pages/ManualSwap'))
const Sessions = lazy(() => import('./pages/Sessions'))
const History = lazy(() => import('./pages/History'))
const CncImport = lazy(() => import('./pages/CncImport'))
const CncCompare = lazy(() => import('./pages/CncCompare'))
const Analytics = lazy(() => import('./pages/Analytics'))
const VehiclePerf = lazy(() => import('./pages/VehiclePerf'))
const Failures = lazy(() => import('./pages/Failures'))
const Stations = lazy(() => import('./pages/Stations'))
const Timeline = lazy(() => import('./pages/Timeline'))
const Settings = lazy(() => import('./pages/Settings'))

interface Route { path: string; title: string; group: string; comp: ComponentType; role?: Role }
const ROUTES: Route[] = [
  { path: 'overview', title: 'Overview Dashboard', group: 'Operations', comp: Overview },
  { path: 'monitor', title: 'Live Swap Monitor', group: 'Operations', comp: Monitor },
  { path: 'vehicles', title: 'Vehicle Management', group: 'Operations', comp: Vehicles },
  { path: 'manual', title: 'Manual Swap Operations', group: 'Operations', comp: ManualSwap, role: 'ENGINEER' },
  { path: 'sessions', title: 'Test Sessions', group: 'Operations', comp: Sessions },
  { path: 'history', title: 'Swap History', group: 'Operations', comp: History },
  { path: 'cnc-import', title: 'CNC Data Import', group: 'CNC Validation', comp: CncImport, role: 'ENGINEER' },
  { path: 'cnc-compare', title: 'CNC Comparison', group: 'CNC Validation', comp: CncCompare },
  { path: 'analytics', title: 'Engineering Analytics', group: 'Analytics', comp: Analytics },
  { path: 'performance', title: 'Vehicle Performance', group: 'Analytics', comp: VehiclePerf },
  { path: 'failures', title: 'Failure Intelligence', group: 'Analytics', comp: Failures },
  { path: 'stations', title: 'Station Analytics', group: 'Analytics', comp: Stations },
  { path: 'timeline', title: 'Engineering Timeline', group: 'Analytics', comp: Timeline },
  { path: 'settings', title: 'Settings', group: 'System', comp: Settings },
]

const current = () => location.hash.replace(/^#\/?/, '').split('?')[0] || 'overview'

export default function App() {
  const [path, setPath] = useState(current())
  const { connected } = useLive()
  const { user, can, logout, authEnabled, refresh } = useAuth()
  const now = useNow(1000)
  const [navOpen, setNavOpen] = useState(false)
  const [menu, setMenu] = useState(false)
  const [pwOpen, setPwOpen] = useState(false)
  useEffect(() => {
    const h = () => { setPath(current()); setNavOpen(false); document.querySelector('.content')?.scrollTo(0, 0) }
    window.addEventListener('hashchange', h)
    return () => window.removeEventListener('hashchange', h)
  }, [])
  useEffect(() => {
    if (!navOpen) return
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setNavOpen(false) }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [navOpen])
  useEffect(() => installLiquid(), [])
  const visible = ROUTES.filter((r) => !r.role || can(r.role))
  const route = visible.find((r) => r.path === path) ?? visible[0]
  const Page = route.comp
  useEffect(() => { document.title = `${route.title} · 6DS Control Center` }, [route])
  const groups = [...new Set(visible.map((r) => r.group))]

  let navIndex = 0
  return (
    <>
    <Galaxy route={ROUTES.indexOf(route)} />
    <AppBanners connected={connected} />
    <div className={`shell ${navOpen ? 'nav-open' : ''}`}>
      <button type="button" className="nav-scrim" aria-label="Close menu" tabIndex={navOpen ? 0 : -1} onClick={() => setNavOpen(false)} />
      <nav className="sidebar" id="main-nav" aria-label="Main navigation">
        <div className="brand">
          <div className="brand-logo"><img src="/brand/sun-mobility-logo.png" alt="SUN Mobility" /></div>
          <div><b>6DS</b><span>Control Center</span></div>
        </div>
        {groups.map((g) => (
          <div key={g} style={{ display: 'contents' }}>
            <div className="nav-group">{g}</div>
            {visible.filter((r) => r.group === g).map((r) => {
              const on = r.path === route.path
              const i = navIndex++
              return (
                <motion.a key={r.path} href={`#/${r.path}`} className={`nav-item ${on ? 'active' : ''}`} aria-current={on ? 'page' : undefined}
                  initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ ...SPRING_SOFT, delay: 0.03 * i }}>
                  {on && <motion.span layoutId="nav-ind" className="nav-ind" transition={SPRING} />}
                  <span className="ico"><Icon name={r.path} /></span><span className="nav-t">{r.title}</span>
                </motion.a>
              )
            })}
          </div>
        ))}
        <div className="side-foot">
          <InstallButton />
          <span className={`sys ${connected ? 'ok' : 'bad'}`}><i />{connected ? 'All systems live' : 'Realtime reconnecting'}</span>
          <span className="dim mono">Cooldown rule · 900 s</span>
        </div>
      </nav>
      <div className="main">
        <header className="topbar">
          <button type="button" className="hamburger" aria-label={navOpen ? 'Close menu' : 'Open menu'} aria-expanded={navOpen} aria-controls="main-nav" onClick={() => setNavOpen(!navOpen)}>
            <span /><span /><span />
          </button>
          <div className="crumb"><span className="eyebrow">{route.group}</span><h1>{route.title}</h1></div>
          <span className="spacer" />
          <span className={`conn ${connected ? 'on' : 'off'}`} title={connected ? 'Real-time channel connected' : 'Reconnecting… data refreshes by polling meanwhile'}>
            <span className={`dot ${connected ? 'live' : 'off'}`} /><span className="conn-t">{connected ? 'Live' : 'Reconnecting'}</span>
          </span>
          <span className="clock" title="Server-synchronised time"><span className="dim">SERVER</span> {fmtTime(new Date(now).toISOString())}</span>
          <div className="user-menu">
            <button type="button" className="actor" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)} title={user ? `${user.display_name} · ${user.role_label}` : ''}>
              <Icon name="user" size={14} /><span className="actor-name">{user?.display_name}</span><span className={`role-chip r-${user?.role}`}>{user?.role_label}</span>
            </button>
            {menu && (
              <div className="menu glass" role="menu" onMouseLeave={() => setMenu(false)}>
                <div className="menu-head"><b>{user?.display_name}</b><span className="dim small">{user?.username} · {user?.role_label}</span></div>
                {authEnabled && <button role="menuitem" onClick={() => { setMenu(false); setPwOpen(true) }}>Change password</button>}
                {authEnabled && <button role="menuitem" onClick={() => { setMenu(false); logout() }}>Sign out</button>}
                {!authEnabled && <div className="dim small" style={{ padding: '6px 10px' }}>Sign-in is disabled on this server.</div>}
              </div>
            )}
          </div>
        </header>
        {user?.role === 'VIEWER' && <div className="ro-banner">Read-only access (Viewer). Ask an administrator if you need to run swaps.</div>}
        <main className="content">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={route.path} className="page"
              initial={{ opacity: 0, y: 14, scale: 0.995 }} animate={{ opacity: 1, y: 0, scale: 1, transition: SPRING_SOFT }}
              exit={{ opacity: 0, y: -6, transition: { duration: 0.12, ease: 'easeIn' } }}>
              <Suspense fallback={<div className="page-skel"><div className="skeleton" style={{ height: 34, width: 280 }} /><div className="skeleton" style={{ height: 240 }} /></div>}><Page /></Suspense>
            </motion.div>
          </AnimatePresence>
        </main>
      </div>
    </div>
    <Modal open={pwOpen} onClose={() => setPwOpen(false)} title="Change password">
      {user && pwOpen && <ChangePassword user={user} onDone={() => { setPwOpen(false); refresh() }} onCancel={() => setPwOpen(false)} />}
    </Modal>
    </>
  )
}
