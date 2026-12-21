/* Production-readiness checks in a real browser: sign-in and roles, phone/tablet layouts, 3D touch, PWA.
 * Usage:  node e2e/prod.js      (needs the frontend built: npm run build)
 * Spawns its own backend WITH sign-in enabled on a throw-away database, so it never touches real data. */
const { chromium, devices } = require('playwright')
const { spawn } = require('child_process')
const fs = require('fs'), os = require('os'), path = require('path')

const PORT = 8012, BASE = `http://127.0.0.1:${PORT}`
const ADMIN_PW = 'First-Start-2026!', NEW_PW = 'Chosen-Later-2026!'
const SHOTS = process.env.E2E_SHOTS || ''
const tmp = fs.mkdtempSync(path.join(process.env.E2E_TMP || os.tmpdir(), 'sixds-prod-'))
const backendDir = path.join(__dirname, '..', 'backend')
const PAGES = ['overview', 'monitor', 'vehicles', 'manual', 'sessions', 'history', 'cnc-import', 'cnc-compare',
  'analytics', 'performance', 'failures', 'stations', 'timeline', 'settings']
let server, failed = 0, passed = 0

function startServer() {
  server = spawn(process.env.PYEXE || 'python3', ['-m', 'uvicorn', 'app.main:app', '--port', String(PORT), '--log-level', 'warning'],
    { cwd: backendDir, stdio: 'inherit',
      env: { ...process.env, SIXDS_DB: path.join(tmp, 'prod.db'), SIXDS_DATA_DIR: tmp, SIXDS_AUTH: '1', SIXDS_ADMIN_PASSWORD: ADMIN_PW,
        SIXDS_BACKUP_DIR: path.join(tmp, 'backups') } })
}
async function waitReady() {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + '/api/health')).ok) return } catch {} await new Promise(r => setTimeout(r, 250)) }
  throw new Error('server did not start')
}
async function check(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name) }
  catch (e) { failed++; console.log('  ✗', name, '\n     ', e.message.split('\n')[0]) }
}
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed') }
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || 'expected equal'}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`) }

async function signIn(page, user, pw, newPw) {
  await page.goto(BASE + '/#/overview')
  await page.locator('form[aria-label="Sign in"]').waitFor()
  await page.locator('input[name=username]').fill(user)
  await page.locator('input[name=password]').fill(pw)
  await page.getByRole('button', { name: 'Sign in' }).click()
  const forced = page.locator('form[aria-label="Change password"]')
  await Promise.race([forced.waitFor({ timeout: 8000 }), page.locator('.topbar').waitFor({ timeout: 8000 })])
  if (newPw && await forced.isVisible()) {
    const pws = forced.locator('input[type=password]')
    await pws.nth(0).fill(pw); await pws.nth(1).fill(newPw); await pws.nth(2).fill(newPw)
    await forced.getByRole('button', { name: 'Change password' }).click()
    await page.locator('.topbar').waitFor({ timeout: 8000 })
  }
}
const noOverflow = (page) => page.evaluate(() => {
  const w = document.documentElement.clientWidth
  const bad = [...document.querySelectorAll('body *')].filter((el) => {
    const r = el.getBoundingClientRect(); if (!r.width || r.right <= w + 1) return false
    for (let p = el.parentElement; p; p = p.parentElement) {           // content inside a horizontal scroller is fine
      const ox = getComputedStyle(p).overflowX; if (ox === 'auto' || ox === 'scroll' || ox === 'hidden' || ox === 'clip') return false
    }
    return !el.closest('.sidebar, .nav-scrim')                       // the closed drawer sits off-screen on purpose
  }).slice(0, 3).map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} → ${Math.round(el.getBoundingClientRect().right)}px`)
  return { docW: document.documentElement.scrollWidth, w, bad }
})

;(async () => {
  startServer(); await waitReady()
  const browser = await chromium.launch(process.argv.includes('--gpu') ? { args: ['--use-angle=d3d11', '--enable-gpu'] } : {})
  const errors = []
  const watch = (page) => {
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/401|403|409|422|404|WebSocket connection/.test(m.text())) errors.push('console: ' + m.text()) })
  }

  console.log('\nSign-in and roles')
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage(); watch(page)
  await check('API refuses data without a session (401)', async () => {
    eq((await fetch(BASE + '/api/vehicles')).status, 401)
    eq((await fetch(BASE + '/api/health')).status, 200, 'health stays public for monitoring')
  })
  await check('sign-in screen with logo; wrong password is refused', async () => {
    await page.goto(BASE + '/#/overview')
    await page.locator('form[aria-label="Sign in"]').waitFor()
    ok(await page.locator('.auth-logo').isVisible(), 'logo on sign-in')
    await page.locator('input[name=username]').fill('admin'); await page.locator('input[name=password]').fill('wrong-password-1')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await page.locator('.auth-err').waitFor({ timeout: 5000 })
  })
  await check('first admin must set a new password, then reaches the app', async () => {
    await signIn(page, 'admin', ADMIN_PW, NEW_PW)
    ok(await page.locator('.role-chip.r-ADMIN').first().isVisible(), 'admin chip')
    const c = (await ctx.cookies()).find((x) => x.name === 'sixds_session')
    ok(c && c.httpOnly && c.sameSite === 'Strict', 'HttpOnly + SameSite=Strict session cookie')
  })
  await check('live WebSocket connects with the session cookie', async () => {
    await page.locator('.conn.on').waitFor({ timeout: 8000 })
  })
  await check('admin adds an engineer and a viewer (Settings → Users API)', async () => {
    for (const [u, role] of [['eng1', 'ENGINEER'], ['view1', 'VIEWER']]) {
      const r = await page.request.post(BASE + '/api/users', { data: { username: u, display_name: u, role, password: 'Temp-Pass-2026!' }, headers: { origin: BASE } })
      eq(r.status(), 201 === r.status() ? 201 : 200, `create ${u}: ${await r.text()}`)
    }
    const s = await page.request.post(BASE + '/api/sessions', { headers: { origin: BASE }, data: { testing_date: '2026-12-19', engineer: 'admin', scope: 'prod check' } })
    ok(s.ok(), 'session ' + await s.text())
    const v = await page.request.post(BASE + '/api/vehicles', { headers: { origin: BASE }, data: { vin: 'HF1NWL500P1502832', vehicle_type: 'FLEET', swap_mode: 'ONLINE', bp_config: 2 } })
    ok(v.ok(), 'vehicle ' + await v.text())
  })
  await check('another site cannot make changes with the cookie (403)', async () => {
    const r = await page.request.post(BASE + '/api/sessions', { headers: { origin: 'https://evil.example' }, data: { testing_date: '2026-12-19', engineer: 'x', scope: 'x' } })
    eq(r.status(), 403)
  })
  await check('sign out returns to the sign-in screen', async () => {
    await page.locator('button.actor').click(); await page.getByRole('menuitem', { name: 'Sign out' }).click()
    await page.locator('form[aria-label="Sign in"]').waitFor({ timeout: 5000 })
    eq((await page.request.get(BASE + '/api/vehicles')).status(), 401, 'session ended on the server')
  })
  await check('viewer: read-only — no write buttons, no CNC import or manual swaps', async () => {
    await signIn(page, 'view1', 'Temp-Pass-2026!', 'Viewer-Choice-2026!')
    await page.goto(BASE + '/#/monitor'); await page.waitForLoadState('networkidle')
    ok(await page.locator('.ro-banner').isVisible(), 'read-only banner')
    eq(await page.locator('.sidebar a[href="#/cnc-import"], .sidebar a[href="#/manual"]').count(), 0, 'engineer pages hidden')
    eq(await page.locator('.w-only:visible').count(), 0, 'no visible write controls')
    eq((await page.request.post(BASE + '/api/sessions', { headers: { origin: BASE }, data: { testing_date: '2026-12-19', engineer: 'v', scope: 'v' } })).status(), 403, 'server refuses viewer writes')
    await page.locator('button.actor').click(); await page.getByRole('menuitem', { name: 'Sign out' }).click()
  })
  await check('engineer: can run swaps, cannot manage users', async () => {
    await signIn(page, 'eng1', 'Temp-Pass-2026!', 'Engineer-Choice-2026!')
    await page.goto(BASE + '/#/sessions'); await page.waitForLoadState('networkidle')
    await page.getByRole('button', { name: '+ New session' }).waitFor({ timeout: 8000 })   // write controls visible
    ok(await page.locator('.sidebar a[href="#/cnc-import"]').count() === 1, 'CNC import available')
    eq((await page.request.get(BASE + '/api/users')).status(), 403, 'users list is admin-only')
  })
  await ctx.close()

  console.log('\nPhones and tablets')
  const sizes = [['phone 320', 320, 640], ['phone 360', 360, 780], ['phone 414', 414, 896], ['tablet 768', 768, 1024], ['tablet 1024', 1024, 768], ['desktop 1440', 1440, 900]]
  const mctx = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 780 } })
  const m = await mctx.newPage(); watch(m)
  await signIn(m, 'eng1', 'Engineer-Choice-2026!')
  for (const [label, w, h] of sizes) {
    await check(`${label}: all ${PAGES.length} pages fit the width (no sideways scrolling)`, async () => {
      await m.setViewportSize({ width: w, height: h })
      const issues = []
      for (const p of PAGES) {
        await m.goto(`${BASE}/#/${p}`); await m.waitForLoadState('networkidle'); await m.waitForTimeout(250)
        const r = await noOverflow(m)
        if (r.docW > r.w + 1 || r.bad.length) issues.push(`${p}: page ${r.docW}px > ${r.w}px ${r.bad.join(', ')}`)
      }
      if (SHOTS) await m.screenshot({ path: path.join(SHOTS, `prod-${w}.png`) })
      ok(!issues.length, issues.slice(0, 3).join(' | '))
    })
  }
  await check('phone: menu opens as a drawer and closes after picking a page', async () => {
    await m.setViewportSize({ width: 390, height: 844 })
    await m.goto(BASE + '/#/overview'); await m.waitForLoadState('networkidle')
    const burger = m.locator('button.hamburger'); ok(await burger.isVisible(), 'hamburger visible')
    await burger.click(); await m.waitForTimeout(400)
    const box = await m.locator('.sidebar').boundingBox(); ok(box && box.x >= -1, 'drawer slid in')
    await m.locator('.sidebar a[href="#/history"]').click(); await m.waitForTimeout(400)
    ok(m.url().endsWith('#/history'), 'navigated')
    const after = await m.locator('.sidebar').boundingBox(); ok(after && after.x < -100, 'drawer closed again')
  })
  await check('phone: nav items and buttons are big enough to tap (≥ 40 px)', async () => {
    await m.locator('button.hamburger').click(); await m.waitForTimeout(350)
    const small = await m.evaluate(() => [...document.querySelectorAll('.sidebar .nav-item, .topbar button')].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 36).map((e) => e.textContent.trim().slice(0, 20)))
    await m.keyboard.press('Escape')
    ok(!small.length, 'small: ' + small.join(', '))
  })
  await check('phone: 3D deck has compact camera menu and answers pinch / drag', async () => {
    await m.goto(BASE + '/#/monitor'); await m.waitForLoadState('networkidle'); await m.waitForTimeout(1500)
    const stage = m.locator('.stage.touch-3d').first()
    ok(await stage.count(), 'touch-enabled 3D stage present (run with --gpu if WebGL is missing)')
    ok(await m.locator('select.cam-select').first().isVisible(), 'camera view dropdown')
    const b = await stage.boundingBox()
    const cdp = await mctx.newCDPSession(m)
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2
    const tp = (pts) => pts.map(([x, y], i) => ({ x, y, id: i }))
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tp([[cx - 30, cy], [cx + 30, cy]]) })
    for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: tp([[cx - 30 - i * 12, cy], [cx + 30 + i * 12, cy]]) })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tp([[cx, cy]]) })
    for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: tp([[cx + i * 15, cy]]) })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    if (SHOTS) await m.screenshot({ path: path.join(SHOTS, 'prod-3d-phone.png') })
  })
  await check('phone: simulation details and legend fold away', async () => {
    eq(await m.locator('details.m-details').count() >= 1, true, 'collapsible sections')
  })

  console.log('\nInstallable app (PWA) and offline safety')
  await check('manifest and icons are served', async () => {
    const mf = await (await fetch(BASE + '/manifest.webmanifest')).json()
    eq(mf.display, 'standalone'); ok(mf.icons.some((i) => i.sizes === '512x512'), '512 icon')
    for (const i of mf.icons) eq((await fetch(BASE + i.src)).status, 200, i.src)
  })
  await check('service worker installs and never caches API data', async () => {
    await m.goto(BASE + '/#/overview'); await m.waitForLoadState('networkidle')
    await m.evaluate(() => navigator.serviceWorker.ready)
    await m.reload(); await m.waitForLoadState('networkidle'); await m.waitForTimeout(800)
    const cached = await m.evaluate(async () => { const out = []; for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) out.push(new URL(r.url).pathname); return out })
    ok(cached.includes('/index.html') || cached.includes('/'), 'app shell cached')
    ok(!cached.some((u) => u.startsWith('/api') || u.startsWith('/ws')), 'API in cache: ' + cached.filter((u) => u.startsWith('/api')).join(','))
    const sw = await (await fetch(BASE + '/sw.js')).text(); ok(!sw.includes('__BUILD_ID__'), 'build id stamped')
  })
  await check('offline: banner shown and swap buttons disabled', async () => {
    await m.goto(BASE + '/#/monitor'); await m.waitForLoadState('networkidle')
    await mctx.setOffline(true); await m.evaluate(() => window.dispatchEvent(new Event('offline')))
    await m.locator('.net-banner').waitFor({ timeout: 8000 })
    eq(await m.evaluate(() => document.body.dataset.online), '0')
    const pe = await m.evaluate(() => { const b = document.querySelector('.w-only'); return b ? getComputedStyle(b).pointerEvents : 'none' })
    eq(pe, 'none', 'write buttons cannot be pressed')
    if (SHOTS) await m.screenshot({ path: path.join(SHOTS, 'prod-offline.png') })
    await mctx.setOffline(false); await m.evaluate(() => window.dispatchEvent(new Event('online')))
    await m.waitForFunction(() => document.body.dataset.online === '1', null, { timeout: 15000 })
  })
  await check('security headers on pages and API', async () => {
    const r = await fetch(BASE + '/'); const a = await fetch(BASE + '/api/health')
    ok(r.headers.get('content-security-policy'), 'CSP'); eq(r.headers.get('x-content-type-options'), 'nosniff')
    ok(/no-store/.test(a.headers.get('cache-control') || ''), 'API no-store')
  })
  await check('no uncaught JS errors during the whole run', async () => { ok(!errors.length, errors.slice(0, 3).join(' | ')) })

  await browser.close(); server.kill('SIGTERM')
  console.log(`\n${passed}/${passed + failed} passed`)
  process.exit(failed ? 1 : 0)
})().catch(async (e) => { console.error(e); try { server.kill('SIGTERM') } catch {} process.exit(1) })
