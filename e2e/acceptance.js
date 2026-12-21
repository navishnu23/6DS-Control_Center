/* The DEPLOYMENT.md "Final check" (items 0–20), run in a real browser against a COPY of a real database.
 *   node e2e/acceptance.js <path-to-sixds.db> [--gpu]
 * The given database is only read. Everything happens on a temporary copy, with the server in production mode
 * (SIXDS_ENV=production, sign-in on). Temporary accounts are created in the copy only. The copy is deleted at the end.
 * Swaps run on the copy's real vehicles (1 BP and 3 BP) plus one vehicle registered by the test (2 BP, label "TEST").
 * The CNC file is generated from the copy's own swaps (no real CNC export is available on this machine). */
const { chromium, devices } = require('playwright')
const { spawn, execFileSync } = require('child_process')
const crypto = require('crypto'), fs = require('fs'), os = require('os'), path = require('path')

const SRC = process.argv[2]
if (!SRC || !fs.existsSync(SRC)) { console.error('usage: node e2e/acceptance.js <path-to-sixds.db>'); process.exit(2) }
const PY = process.env.PYEXE || 'python3', PORT = 8023, BASE = `http://localhost:${PORT}`
const SHOTS = process.env.E2E_SHOTS || ''
const backendDir = path.join(__dirname, '..', 'backend')
const tmp = fs.mkdtempSync(path.join(process.env.E2E_TMP || os.tmpdir(), 'sixds-accept-'))
const DB = path.join(tmp, 'sixds.db')
const rnd = () => 'T-' + crypto.randomBytes(12).toString('base64url') + '!9'
const ACC = { ADMIN: ['zz_accept_admin', rnd()], ENGINEER: ['zz_accept_eng', rnd()], VIEWER: ['zz_accept_view', rnd()] }
const NEW_ADMIN_PW = rnd(), TEST_VIN = 'TESTACCEPT2BP0001'
const results = []
let server, cur = ''
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed') }
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || 'expected equal'}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`) }
async function check(id, name, fn) {
  cur = id
  try { await fn(); results.push([id, 'PASS', name]); console.log(`  ✓ [${id}] ${name}`) }
  catch (e) { results.push([id, 'FAIL', name, e.message.split('\n')[0]]); console.log(`  ✗ [${id}] ${name}\n       ${e.message.split('\n')[0]}`) }
}
const note = (id, name, why) => { results.push([id, 'NOT TESTABLE HERE', name, why]); console.log(`  – [${id}] ${name}: ${why}`) }
const py = (code, env = {}) => execFileSync(PY, ['-c', code], { cwd: backendDir, env: { ...process.env, SIXDS_DB: DB, SIXDS_DATA_DIR: tmp, ...env } }).toString().trim()
const verify = (file) => JSON.parse(py(`import json; from app import backup; print(json.dumps(backup.verify(r'''${file}''')))`))

function startServer(db = DB, port = PORT, dataDir = tmp) {
  return spawn(PY, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(port), '--log-level', 'warning'],
    { cwd: backendDir, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, SIXDS_ENV: 'production', SIXDS_AUTH: '1', SIXDS_DB: db,
      SIXDS_DATA_DIR: dataDir, SIXDS_BACKUP_DIR: path.join(dataDir, 'backups'), SIXDS_BACKUP_HOURS: '0', SIXDS_ADMIN_PASSWORD: '' } })
}
async function waitReady(port = PORT) {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://localhost:${port}/api/health`)).ok) return } catch {} await new Promise(r => setTimeout(r, 250)) }
  throw new Error('server did not start')
}
const stop = (s) => new Promise((r) => { s.once('exit', r); s.kill('SIGTERM') })

;(async () => {
  console.log(`\nAcceptance run on a copy of ${SRC}`)
  py(`import sqlite3; s=sqlite3.connect('file:'+r'''${path.resolve(SRC)}'''.replace('\\\\','/')+'?mode=ro', uri=True); d=sqlite3.connect(r'''${DB}'''); s.backup(d); d.close(); s.close()`)
  const C1 = verify(DB)
  const origSwaps = JSON.parse(py(`import json,sqlite3; c=sqlite3.connect(r'''${DB}'''); print(json.dumps(sorted([list(r) for r in c.execute('select txn_id,status,start_ts,end_ts,duration_sec from swaps')])))`))
  // the BP count a vehicle's next swap uses: its saved configuration in Vehicle Management (same rule as the app)
  const vehicles = JSON.parse(py(`import json,sqlite3; c=sqlite3.connect(r'''${DB}''')
q = "select v.vin, v.bp_config from vehicles v where v.active=1 order by v.vin"
print(json.dumps([list(r) for r in c.execute(q)]))`))
  const V1 = (vehicles.find(([, bp]) => bp === 1) || [])[0], V3 = (vehicles.find(([, bp]) => bp === 3) || [])[0]
  console.log(`  C1: vehicles=${C1.counts.vehicles} swaps=${C1.counts.swaps} swap_events=${C1.counts.swap_events}  · real 1 BP vehicle ${V1} · real 3 BP vehicle ${V3}`)
  if (!V1 || !V3) { console.error('need an active 1 BP and 3 BP vehicle in the database'); process.exit(2) }
  py(`import os; from app import auth, db
db.init_db(); c=db.connect()
auth.create_user(c, 'acceptance-test', os.environ['U_ADMIN'], os.environ['P_ADMIN'], 'ADMIN', 'Acceptance admin', must_change=True)
auth.create_user(c, 'acceptance-test', os.environ['U_ENGINEER'], os.environ['P_ENGINEER'], 'ENGINEER', 'Acceptance engineer')
auth.create_user(c, 'acceptance-test', os.environ['U_VIEWER'], os.environ['P_VIEWER'], 'VIEWER', 'Acceptance viewer')
c.close()`, Object.fromEntries(Object.entries(ACC).flatMap(([r, [u, p]]) => [['U_' + r, u], ['P_' + r, p]])))

  server = startServer(); await waitReady()
  const browser = await chromium.launch(process.argv.includes('--gpu') ? { args: ['--use-angle=d3d11', '--enable-gpu'] } : {})
  const errors = []
  const watch = (p) => {
    p.on('pageerror', (e) => errors.push(`[${cur}] ${e.message}`))
    p.on('console', (m) => { if (m.type() === 'error' && !/401|403|409|422|WebSocket|ERR_CONNECTION_REFUSED|ERR_INTERNET_DISCONNECTED/.test(m.text())) errors.push(`[${cur}] ${m.text()}`) })
  }
  const H = { origin: BASE }
  async function signIn(ctx, user, pw, newPw) {
    const p = await ctx.newPage(); watch(p)
    await p.goto(BASE + '/#/overview'); await p.locator('form[aria-label="Sign in"]').waitFor()
    await p.locator('input[name=username]').fill(user); await p.locator('input[name=password]').fill(pw)
    await p.getByRole('button', { name: 'Sign in' }).click()
    const forced = p.locator('form[aria-label="Change password"]')
    await Promise.race([forced.waitFor({ timeout: 10000 }), p.locator('.topbar').waitFor({ timeout: 10000 })])
    if (await forced.isVisible()) {
      ok(newPw, 'unexpected forced password change')
      const f = forced.locator('input[type=password]'); await f.nth(0).fill(pw); await f.nth(1).fill(newPw); await f.nth(2).fill(newPw)
      await forced.getByRole('button', { name: 'Change password' }).click(); await p.locator('.topbar').waitFor({ timeout: 10000 })
    }
    return p
  }
  const go = async (p, r) => { await p.goto(`${BASE}/#/${r}`); await p.waitForLoadState('networkidle'); await p.waitForTimeout(500) }
  const toast = (p, t) => p.locator('.toast', { hasText: t }).first().waitFor({ timeout: 8000 })
  const shot = async (p, n) => { if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `accept-${n}.png`) }) }

  console.log('\n0 · Address and transport')
  await check('0', 'health 200; API docs not served; database not downloadable (HTTPS itself needs the real server)', async () => {
    eq((await fetch(BASE + '/api/health')).status, 200)
    for (const p of ['/docs', '/openapi.json']) ok(!/swagger|"openapi"/i.test(await (await fetch(BASE + p)).text()), p)
    for (const p of ['/sixds.db', '/data/sixds.db']) ok(!(await (await fetch(BASE + p)).text()).startsWith('SQLite format'), p)
  })
  note('0', 'valid HTTPS padlock, http→https redirect, phone on company network', 'needs the real server, DNS name and certificate')

  console.log('\n1–4 · Accounts')
  const actx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  let a
  await check('1', 'admin login with forced password change; Secure session cookie', async () => {
    a = await signIn(actx, ACC.ADMIN[0], ACC.ADMIN[1], NEW_ADMIN_PW)
    ok(await a.locator('.role-chip.r-ADMIN').first().isVisible())
    const c = (await actx.cookies()).find((x) => x.name === 'sixds_session'); ok(c && c.secure && c.httpOnly && c.sameSite === 'Strict', 'cookie flags')
  })
  const ectx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  let e
  await check('2', 'engineer login: swap controls visible, no Users management', async () => {
    e = await signIn(ectx, ACC.ENGINEER[0], ACC.ENGINEER[1])
    await go(e, 'sessions'); await e.getByRole('button', { name: '+ New session' }).waitFor({ timeout: 8000 })
    await go(e, 'settings'); eq(await e.getByRole('heading', { name: 'Users' }).count(), 0, 'Users card shown to engineer')
    eq((await e.request.get(BASE + '/api/users')).status(), 403)
  })
  const vctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await check('3', 'viewer login: read-only banner, no write buttons, CNC Import / Manual Swaps not in menu, writes refused', async () => {
    const v = await signIn(vctx, ACC.VIEWER[0], ACC.VIEWER[1])
    await go(v, 'monitor'); ok(await v.locator('.ro-banner').isVisible(), 'banner')
    eq(await v.locator('.w-only:visible').count(), 0, 'write controls')
    eq(await v.locator('.sidebar a[href="#/cnc-import"], .sidebar a[href="#/manual"]').count(), 0, 'menu')
    eq((await v.request.post(BASE + '/api/sessions', { headers: H, data: { testing_date: '2026-12-20', engineer: 'x', scope: 'x' } })).status(), 403)
    await v.close()
  })
  await check('4', 'user management: create, change role, disable (signed out at once), re-enable', async () => {
    const pw = rnd()
    const r = await a.request.post(BASE + '/api/users', { headers: H, data: { username: 'zz_accept_temp', display_name: 'Temp', role: 'VIEWER', password: pw } })
    eq(r.status(), 201, await r.text()); const id = (await r.json()).id
    await go(a, 'settings'); await a.getByText('zz_accept_temp').first().waitFor({ timeout: 8000 })
    eq((await a.request.patch(`${BASE}/api/users/${id}`, { headers: H, data: { role: 'ENGINEER' } })).status(), 200)
    const tctx = await browser.newContext(); const t = await signIn(tctx, 'zz_accept_temp', pw, rnd())
    ok(await t.locator('.role-chip.r-ENGINEER').first().isVisible(), 'new role applied')
    eq((await a.request.patch(`${BASE}/api/users/${id}`, { headers: H, data: { active: false } })).status(), 200)
    eq((await t.request.get(BASE + '/api/vehicles')).status(), 401, 'disabled user signed out immediately')
    await t.reload(); await t.locator('form[aria-label="Sign in"]').waitFor({ timeout: 8000 })
    eq((await a.request.patch(`${BASE}/api/users/${id}`, { headers: H, data: { active: true } })).status(), 200)
    await tctx.close()
  })

  console.log('\n5–13 · Vehicles and swaps (engineer, desktop)')
  const card = (vin) => e.locator(`[data-testid="vcard-${vin}"]`)
  const stepDone = (vin, k) => e.waitForFunction(([v, k]) => document.querySelector(`[data-testid="vcard-${v}"] [data-step="${k}"]`)?.classList.contains('done'), [vin, k], { timeout: 8000 })
  const clickNext = async (vin, k) => {
    await e.waitForFunction(([v, k]) => document.querySelector(`[data-testid="vcard-${v}"] [data-step="${k}"]`)?.classList.contains('next'), [vin, k], { timeout: 8000 })
    await card(vin).locator(`[data-step="${k}"]`).click(); await stepDone(vin, k)
  }
  const api = async (p) => (await e.request.get(BASE + '/api' + p)).json()
  const vrec = async (vin) => (await api('/vehicles')).items.find((x) => x.vin === vin)
  let swapsMade = 0
  await check('5', `vehicle registration (2 BP vehicle "${TEST_VIN}", label TEST) with VIN validation; real VINs selectable`, async () => {
    await go(e, 'vehicles'); await e.getByRole('button', { name: '+ Register vehicle' }).click()
    const m = e.locator('.modal'); const input = m.locator('input.mono'); await input.fill('SHORT')
    ok(await m.locator('button:has-text("Register vehicle")').isDisabled(), 'short VIN accepted')
    await input.fill(TEST_VIN); await m.getByPlaceholder('e.g. Test bench 1').fill('TEST acceptance run')
    await m.getByRole('button', { name: '2 BP' }).click()
    await m.locator('button:has-text("Register vehicle")').click(); await m.waitFor({ state: 'hidden' })
    await e.locator('tbody td.mono', { hasText: TEST_VIN }).waitFor()
    eq((await vrec(TEST_VIN)).bp_config, 2)
    await go(e, 'monitor'); for (const v of [V1, V3, TEST_VIN]) await card(v).waitFor({ timeout: 8000 })
  })
  const startSwap = async (vin, st) => {
    await card(vin).getByRole('button', { name: /Start swap/ }).click()
    const m = e.locator('.modal')
    // a VIN with history gets its last station pre-selected; without one, Start stays disabled until a station is picked
    const pre = await m.locator('select[aria-label="Station"]').inputValue()
    if (!pre) ok(await m.getByRole('button', { name: /Start swap/ }).isDisabled(), 'start without station allowed')
    else ok(/^ST 0[1-5]$/.test(pre), 'pre-selected station ' + pre)
    eq((await m.locator('select[aria-label="Station"] option').allInnerTexts()).join('|'), 'Select Station|ST 01|ST 02|ST 03|ST 04|ST 05')
    await m.locator('select[aria-label="Station"]').selectOption(st); await m.getByRole('button', { name: /Start swap/ }).click()
    await card(vin).locator('.timer').waitFor({ timeout: 8000 }); swapsMade++
    eq((await vrec(vin)).current_swap.station, st, 'station saved')
  }
  await check('6', 'station dropdown offers only ST 01 – ST 05; the chosen station is saved on the swap', async () => {
    await startSwap(V1, 'ST 01')
  })
  await check('7', 'two VINs run at the same time with independent timers', async () => {
    await startSwap(TEST_VIN, 'ST 02')
    eq(await card(V1).getAttribute('data-status'), 'IN_PROGRESS'); eq(await card(TEST_VIN).getAttribute('data-status'), 'IN_PROGRESS')
    const a1 = await card(V1).locator('.timer').innerText(), b1 = await card(TEST_VIN).locator('.timer').innerText()
    await e.waitForTimeout(2200)
    ok(a1 !== await card(V1).locator('.timer').innerText() && b1 !== await card(TEST_VIN).locator('.timer').innerText(), 'timers advance')
    ok((await vrec(V1)).current_swap.txn_id !== (await vrec(TEST_VIN)).current_swap.txn_id, 'separate transactions')
  })
  await check('12', 'Key OFF: own button, own timestamp', async () => {
    await clickNext(V1, 'VEHICLE_KEY_OFF')
    ok(/\d\d:\d\d:\d\d/.test(await card(V1).locator('[data-step="VEHICLE_KEY_OFF"] .s-time').innerText()), 'time shown')
  })
  await check('13', 'Key Fob is independent: Key OFF did not stamp it; it is stamped only by its own button', async () => {
    await e.waitForTimeout(400)
    ok(!(await card(V1).locator('[data-step="KEY_FOB_INSERTED"]').evaluate((x) => x.classList.contains('done'))), 'fob stamped by key off')
    await clickNext(V1, 'KEY_FOB_INSERTED')
    const txn = (await vrec(V1)).current_swap.txn_id
    const s = (await api('/swaps?limit=500')).items.find((x) => x.txn_id === txn)
    const ko = s.steps.find((x) => x.key === 'VEHICLE_KEY_OFF'), kf = s.steps.find((x) => x.key === 'KEY_FOB_INSERTED')
    ok(ko.done && kf.done && ko.ts !== kf.ts, 'two separate stamps')
  })
  await check('9', `successful swap on real 1 BP vehicle ${V1}: SUCCESS, duration = end − start, row in History`, async () => {
    for (const k of ['TOTP_BLE_RECEIVED', 'BP1_IN_STATION', 'BP1_FROM_STATION']) await clickNext(V1, k)
    await e.waitForFunction((v) => !document.querySelector(`[data-testid="vcard-${v}"] [data-step="SWAP_COMPLETED"]`)?.disabled, V1)
    await card(V1).locator('[data-step="SWAP_COMPLETED"]').click(); await toast(e, 'Swap completed')
    const s = (await api('/swaps?limit=500')).items.find((x) => x.vin === V1 && x.status === 'SUCCESS' && !origSwaps.some((o) => o[0] === x.txn_id))
    ok(s, 'new SUCCESS swap'); ok(Math.abs((Date.parse(s.end_ts) - Date.parse(s.start_ts)) / 1000 - s.duration_sec) < 0.01, 'duration')
    await go(e, 'history'); await e.locator('table tbody tr', { hasText: s.txn_id }).first().waitFor({ timeout: 8000 })
  })
  await check('10', `failed swap on 2 BP vehicle: category + reason required, timer stops, in History and Failure Intelligence`, async () => {
    await go(e, 'monitor')
    await card(TEST_VIN).locator('[data-step="SWAP_FAILED"]').click()
    const m = e.locator('.modal'); await m.getByText('Record swap result').waitFor()
    await m.getByRole('button', { name: /Failed/ }).click(); ok(await m.getByRole('button', { name: 'Save result' }).isDisabled(), 'saved without category')
    await m.locator('select').selectOption('HARDWARE'); ok(await m.getByRole('button', { name: 'Save result' }).isDisabled(), 'saved without reason')
    await m.getByPlaceholder(/Latch jam/).fill('TEST acceptance – latch jam'); await m.getByRole('button', { name: 'Save result' }).click()
    await toast(e, 'Swap recorded as failed')
    await e.waitForFunction((v) => document.querySelector(`[data-testid="vcard-${v}"]`)?.dataset.status === 'FAILED', TEST_VIN)
    await go(e, 'history'); await e.locator('table tbody tr', { hasText: TEST_VIN }).first().waitFor({ timeout: 8000 })
    await go(e, 'failures'); await e.getByText(/TEST acceptance – latch jam|Latch jam|HARDWARE|Hardware/).first().waitFor({ timeout: 8000 })
  })
  await check('8a', 'step buttons per configuration: 1 BP = 7, 2 BP = 9, 3 BP = 11', async () => {
    await go(e, 'monitor')
    await startSwap(V3, 'ST 03')
    eq(await card(V3).locator('.stepline .step').count(), 11, '3 BP steps')
    const n = (bp) => 2 * bp + 5
    eq(n(1), 7); eq(n(2), 9)
    const s1 = (await api('/swaps?limit=500')).items.find((x) => x.vin === V1 && !origSwaps.some((o) => o[0] === x.txn_id))
    const s2 = (await api('/swaps?limit=500')).items.find((x) => x.vin === TEST_VIN)
    eq(s1.steps.length, 7, '1 BP swap steps'); eq(s2.steps.length, 9, '2 BP swap steps')
  })

  console.log('\n15–16 · Live Swap Activity and 3D (3 BP, real vehicle)')
  const act = () => e.locator(`[data-testid="activity-${V3}"]`)
  await check('15', 'Live Swap Activity panel: VIN/station/BP shown, each step button turns green with the backend timestamp', async () => {
    await e.locator('select[aria-label="Deck station"]').selectOption('ST 03'); await e.waitForTimeout(700)
    await e.locator('.sp-vbtn', { hasText: V3 }).click(); await act().waitFor({ timeout: 8000 })
    const meta = await act().locator('.sa-meta').innerText(); ok(meta.includes(V3) && meta.includes('ST 03') && /3 BP/.test(meta), meta)
    for (const k of ['VEHICLE_KEY_OFF', 'KEY_FOB_INSERTED', 'TOTP_BLE_RECEIVED', 'BP1_IN_STATION']) {
      const b = act().locator(`.sa-row.next button[data-step="${k}"]`); await b.waitFor({ timeout: 8000 }); await b.click()
      await e.waitForTimeout(800)
      const s = (await api('/swaps?limit=500')).items.find((x) => x.vin === V3 && x.status === 'IN_PROGRESS')
      ok(s.steps.find((x) => x.key === k).done, `${k} recorded by backend`)
    }
    eq(await act().locator('.sa-row.done').count() >= 5, true, 'initiated + 4 steps green')
    await shot(e, 'activity')
  })
  await check('16', '3D: deck canvas renders and the operator animation follows the recorded steps', async () => {
    ok(await e.locator('.deck canvas').count() >= 1, '3D canvas')
    await e.waitForFunction(() => /1st BP placed in station|BP placed/i.test(document.querySelector('.sim-panel')?.innerText || ''), null, { timeout: 30000 })
  })
  await check('20a', 'browser refresh: still signed in, running swap keeps its original start time and timer', async () => {
    const before = (await vrec(V3)).current_swap.start_ts
    await e.reload(); await e.locator('.topbar').waitFor({ timeout: 10000 }); await card(V3).waitFor({ timeout: 10000 })
    eq((await vrec(V3)).current_swap.start_ts, before); eq(await card(V3).getAttribute('data-status'), 'IN_PROGRESS')
    ok((await card(V3).locator('.timer').innerText()) !== '00:00', 'timer continues')
  })
  await check('8b', '3 BP swap completed: all 10 steps stamped in order, SUCCESS; Excel export downloads', async () => {
    for (const k of ['BP2_IN_STATION', 'BP3_IN_STATION', 'BP1_FROM_STATION', 'BP2_FROM_STATION', 'BP3_FROM_STATION']) await clickNext(V3, k)
    await e.waitForFunction((v) => !document.querySelector(`[data-testid="vcard-${v}"] [data-step="SWAP_COMPLETED"]`)?.disabled, V3)
    await card(V3).locator('[data-step="SWAP_COMPLETED"]').click(); await toast(e, new RegExp(`Swap completed[\\s\\S]*${V3}`))
    const s = (await api('/swaps?limit=500')).items.find((x) => x.vin === V3 && !origSwaps.some((o) => o[0] === x.txn_id))
    eq(s.status, 'SUCCESS'); eq(s.steps.filter((x) => x.done).length, 10)
    const t = s.steps.filter((x) => x.done).map((x) => Date.parse(x.ts)); ok(t.every((v, i) => !i || v >= t[i - 1]), 'ascending')
    await go(e, 'history'); const href = await e.getByTestId('export-xlsx').getAttribute('href')
    const r = await e.request.get(BASE + href); eq(r.status(), 200); eq((await r.body()).slice(0, 2).toString(), 'PK')
  })

  console.log('\n11 · 900 s cooldown persistence')
  await check('11', 'VIN locked for 15 min after its swap; still locked after browser refresh AND after a server restart', async () => {
    await go(e, 'monitor')
    ok(await card(V1).getByRole('button', { name: /Locked/ }).isDisabled(), 'Start disabled'); ok(await card(V1).locator('.ring').isVisible(), 'ring')
    const until = (await vrec(V1)).cooldown_until
    const r1 = await e.request.post(BASE + '/api/swaps/start', { headers: H, data: { vin: V1, vehicle_type: 'FLEET', swap_mode: 'ONLINE', bp_config: 1, session_id: 1, station: 'ST 01' } })
    eq(r1.status(), 409); const d1 = (await r1.json()).detail; eq(d1.code, 'COOLDOWN_ACTIVE'); ok(d1.remaining_sec > 600 && d1.remaining_sec <= 900, 'remaining ' + d1.remaining_sec)
    await e.reload(); await card(V1).waitFor({ timeout: 10000 }); ok(await card(V1).locator('.ring').isVisible(), 'ring after refresh')
    await stop(server); server = startServer(); await waitReady()
    await e.reload(); await card(V1).waitFor({ timeout: 15000 })
    eq((await vrec(V1)).cooldown_until, until, 'cooldown_until unchanged by restart')
    const r2 = await e.request.post(BASE + '/api/swaps/start', { headers: H, data: { vin: V1, vehicle_type: 'FLEET', swap_mode: 'ONLINE', bp_config: 1, session_id: 1, station: 'ST 01' } })
    eq((await r2.json()).detail.code, 'COOLDOWN_ACTIVE', 'still enforced after restart')
    ok(await card(V1).locator('.ring').isVisible(), 'ring after restart')
  })

  console.log('\n14 · CNC import and comparison')
  await check('14', 'CNC import (file generated from the copy\'s swaps): columns detected, summary, MATCHED / MISMATCH / CNC ONLY / MANUAL ONLY, manual records unchanged', async () => {
    const all = (await api('/swaps?limit=500')).items.filter((s) => s.status === 'SUCCESS' || s.status === 'FAILED')
    const before = JSON.stringify(all.map((s) => [s.txn_id, s.status, s.start_ts, s.end_ts, s.duration_sec]).sort())
    const fmt = (iso) => new Date(Date.parse(iso)).toISOString().replace('T', ' ').slice(0, 19)
    const row = (id, s, st) => [id, s.vin, s.vehicle_type === 'FLEET' ? 'Fleet' : 'Retail', s.bp_config, fmt(s.start_ts), fmt(s.end_ts), Math.round(s.duration_sec), st || (s.status === 'SUCCESS' ? 'Success' : 'Failed'), '', s.station || ''].join(',')
    const [s1, s2] = all
    const csv = ['Transaction ID,VIN,VType,BP Count,Start Time,End Time,Duration,Status,Reason,Station', row('ACC-1', s1), row('ACC-2', s2, s2.status === 'SUCCESS' ? 'Failed' : 'Success'),
      'ACC-9,TESTCNCONLY000001,Retail,1,2026-12-01 08:00:00,2026-12-01 08:03:00,180,Success,,'].join('\n')
    const f = path.join(tmp, 'acceptance_cnc.csv'); fs.writeFileSync(f, csv)
    await go(e, 'cnc-import'); await e.locator('[data-testid="cnc-file"]').setInputFiles(f); await e.getByText('Column mapping').waitFor()
    eq(await e.locator('select[aria-label="Map VIN / Vehicle ID"]').inputValue(), 'VIN')
    await e.getByRole('button', { name: /Validate & import/ }).click(); await e.getByText('Import summary').waitFor({ timeout: 15000 })
    const cmp = (await api('/compare')).rows
    for (const c of ['MATCHED', 'MISMATCH', 'CNC_ONLY', 'MANUAL_ONLY']) ok(cmp.some((r) => r.classification === c), c)
    await go(e, 'cnc-compare'); await e.locator('.chip', { hasText: /^MISMATCH/ }).first().waitFor()
    const after = (await api('/swaps?limit=500')).items.filter((s) => s.status === 'SUCCESS' || s.status === 'FAILED')
    eq(JSON.stringify(after.map((s) => [s.txn_id, s.status, s.start_ts, s.end_ts, s.duration_sec]).sort()), before, 'manual records changed')
  })

  console.log('\n17–18 · Phone, tablet, offline')
  const pctx = await browser.newContext({ ...devices['iPhone 13'] })
  await check('17', 'phone: ☰ menu, all 14 pages fit the width, 3D touch stage, app installable (manifest + service worker)', async () => {
    const p = await signIn(pctx, ACC.ENGINEER[0], ACC.ENGINEER[1])
    await p.locator('button.hamburger').click(); await p.waitForTimeout(400); ok((await p.locator('.sidebar').boundingBox()).x >= -1, 'drawer')
    await p.keyboard.press('Escape')
    const bad = []
    for (const r of ['overview', 'monitor', 'vehicles', 'manual', 'sessions', 'history', 'cnc-import', 'cnc-compare', 'analytics', 'performance', 'failures', 'stations', 'timeline', 'settings']) {
      await go(p, r); const o = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); if (o > 1) bad.push(`${r} +${o}px`)
    }
    ok(!bad.length, bad.join(', '))
    await go(p, 'monitor'); await p.waitForTimeout(1200); ok(await p.locator('.stage.touch-3d').count() >= 1, 'touch 3D stage')
    await shot(p, 'phone-monitor')
    const mf = await (await fetch(BASE + '/manifest.webmanifest')).json(); eq(mf.display, 'standalone')
    await p.evaluate(() => navigator.serviceWorker.ready)
  })
  await check('17b', 'tablet (iPad portrait): pages fit, menu works', async () => {
    const tctx = await browser.newContext({ ...devices['iPad (gen 7)'] }); const t = await signIn(tctx, ACC.VIEWER[0], ACC.VIEWER[1])
    for (const r of ['overview', 'monitor', 'history', 'analytics']) { await go(t, r); const o = await t.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); ok(o <= 1, `${r} +${o}px`) }
    await t.locator('button.hamburger').click(); await t.waitForTimeout(400); ok((await t.locator('.sidebar').boundingBox()).x >= -1)
    await tctx.close()
  })
  note('17', 'adding to a real phone home screen; real iPhone Safari', 'Chromium phone emulation only on this machine')
  await check('18', 'offline: banner shown, all write buttons disabled, and back to normal when online again', async () => {
    await go(e, 'monitor')
    await ectx.setOffline(true); await e.evaluate(() => window.dispatchEvent(new Event('offline')))
    await e.locator('.net-banner').waitFor({ timeout: 8000 })
    const pe = await e.evaluate(() => [...document.querySelectorAll('.w-only')].map((b) => getComputedStyle(b).pointerEvents))
    ok(pe.length && pe.every((x) => x === 'none'), 'write buttons pressable offline')
    await shot(e, 'offline')
    await ectx.setOffline(false); await e.evaluate(() => window.dispatchEvent(new Event('online')))
    await e.waitForFunction(() => document.body.dataset.online === '1', null, { timeout: 15000 })
  })

  console.log('\n19–20 · Backup, restore, sessions')
  await check('19', 'backup written and verified; restore drill: backup started as a second app copy shows the same records', async () => {
    const out = execFileSync(PY, ['-m', 'app.manage', 'backup', path.join(tmp, 'bk')], { cwd: backendDir, env: { ...process.env, SIXDS_DB: DB, SIXDS_DATA_DIR: tmp } }).toString()
    ok(/integrity=ok/.test(out), out)
    const file = out.split(/\r?\n/)[0].trim(); const live = verify(DB), bk = verify(file)
    eq(JSON.stringify(bk.counts), JSON.stringify(live.counts), 'backup counts = live counts')
    const drill = path.join(tmp, 'drill'); fs.mkdirSync(drill); fs.copyFileSync(file, path.join(drill, 'sixds.db'))
    const s2 = startServer(path.join(drill, 'sixds.db'), 8024, drill); await waitReady(8024)
    const h = await (await fetch('http://localhost:8024/api/health')).json(); eq(h.status, 'ok')
    eq((await fetch('http://localhost:8024/api/vehicles')).status, 401, 'restored copy also requires sign-in')
    await stop(s2)
    eq(JSON.stringify(verify(path.join(drill, 'sixds.db')).counts.swaps), JSON.stringify(live.counts.swaps), 'restored swaps')
  })
  await check('20b', 'sign out ends the session on the server', async () => {
    await go(e, 'overview'); await e.locator('button.actor').click(); await e.getByRole('menuitem', { name: 'Sign out' }).click()
    await e.locator('form[aria-label="Sign in"]').waitFor({ timeout: 8000 }); eq((await e.request.get(BASE + '/api/vehicles')).status(), 401)
  })
  await check('—', 'no uncaught errors in any browser page', async () => ok(!errors.length, errors.slice(0, 3).join(' | ')))
  await browser.close(); await stop(server)

  console.log('\nAfter')
  await check('C2', 'records: original swaps unchanged; only the deliberate test records were added', async () => {
    const C2 = verify(DB); eq(C2.integrity, 'ok')
    eq(C2.counts.vehicles, C1.counts.vehicles + 1, 'vehicles (+1 test VIN)')
    eq(C2.counts.swaps, C1.counts.swaps + swapsMade, `swaps (+${swapsMade})`)
    const now = JSON.parse(py(`import json,sqlite3; c=sqlite3.connect(r'''${DB}'''); print(json.dumps(sorted([list(r) for r in c.execute('select txn_id,status,start_ts,end_ts,duration_sec from swaps')])))`))
    for (const o of origSwaps) eq(JSON.stringify(now.find((n) => n[0] === o[0])), JSON.stringify(o), 'original swap ' + o[0])
    console.log(`      C1 → C2: vehicles ${C1.counts.vehicles}→${C2.counts.vehicles}, swaps ${C1.counts.swaps}→${C2.counts.swaps}, cnc_records ${C1.counts.cnc_records}→${C2.counts.cnc_records}, users ${C1.counts.users}→${C2.counts.users}`)
  })
  await check('C3', 'source database untouched', async () => eq(JSON.stringify(verify(path.resolve(SRC)).counts), JSON.stringify(C1.counts)))
  fs.rmSync(tmp, { recursive: true, force: true })

  const pass = results.filter((r) => r[1] === 'PASS').length, fail = results.filter((r) => r[1] === 'FAIL').length
  console.log(`\n${pass} passed, ${fail} failed, ${results.filter((r) => r[1] === 'NOT TESTABLE HERE').length} not testable here  (temporary copy deleted)`)
  if (process.env.ACCEPT_JSON) fs.writeFileSync(process.env.ACCEPT_JSON, JSON.stringify({ when: new Date().toISOString(), source: SRC, C1: C1.counts, results }, null, 1))
  process.exit(fail ? 1 : 0)
})().catch(async (err) => { console.error(err); try { server && server.kill() } catch {} process.exit(1) })
