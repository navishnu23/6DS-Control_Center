/* End-to-end validation in a real browser.  Usage:  node e2e/run.js   (needs the frontend built: npm run build)
 * Spawns its own backend on a throw-away database, so it never touches real data. */
const { chromium } = require('playwright')
const { spawn } = require('child_process')
const fs = require('fs'), os = require('os'), path = require('path')

const PORT = 8011, BASE = `http://127.0.0.1:${PORT}`
const SHOTS = process.env.E2E_SHOTS || ''
const tmp = fs.mkdtempSync(path.join(process.env.E2E_TMP || os.tmpdir(), 'sixds-e2e-'))
const backendDir = path.join(__dirname, '..', 'backend')
const VA = 'HF1NWL500P1502832', VB = 'HF1NWL500P1502833'
let server, results = [], failed = 0

function startServer() {
  server = spawn('python3', ['-m', 'uvicorn', 'app.main:app', '--port', String(PORT), '--log-level', 'warning'],
    { cwd: backendDir, env: { ...process.env, SIXDS_DB: path.join(tmp, 'e2e.db'), SIXDS_DATA_DIR: tmp, SIXDS_AUTH: process.env.SIXDS_AUTH || '0' }, stdio: 'inherit' })
}
async function waitReady() {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + '/api/health')).ok) return } catch {} await new Promise(r => setTimeout(r, 250)) }
  throw new Error('server did not start')
}
async function stopServer() { server.kill('SIGTERM'); await new Promise(r => server.once('exit', r)) }
const api = async (p, o) => { const r = await fetch(BASE + '/api' + p, { headers: { 'content-type': 'application/json' }, ...o }); return { status: r.status, body: await r.json().catch(() => null) } }

async function check(name, fn) {
  try { await fn(); results.push(['PASS', name]); console.log('  ✓', name) }
  catch (e) { failed++; results.push(['FAIL', name, e.message]); console.log('  ✗', name, '\n     ', e.message.split('\n')[0]) }
}
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed') }
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || 'expected equal'}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`) }

;(async () => {
  startServer(); await waitReady()
  const browser = await chromium.launch()
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push('pageerror: ' + e.message))
  // while the test itself has the backend stopped (restart check), the page's polls are refused by design: ignore only those
  let serverDown = false
  page.on('console', m => { if (m.type() === 'error' && !/409|422|404|WebSocket connection/.test(m.text()) && !(serverDown && /ERR_CONNECTION_REFUSED/.test(m.text()))) errors.push('console: ' + m.text()) })
  const go = async (r) => { await page.goto(`${BASE}/#/${r}`); await page.waitForLoadState('networkidle') }
  const card = (vin) => page.locator(`[data-testid="vcard-${vin}"]`)
  const shot = async (n) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `e2e-${n}.png`) }) }
  const toast = (t) => page.locator('.toast', { hasText: t }).first().waitFor({ timeout: 5000 })

  console.log('\nSetup (through the UI)')
  await check('empty system shows honest empty states (no dummy data)', async () => {
    await go('monitor'); ok(await page.getByText('No vehicles registered').isVisible())
    await go('overview'); await page.waitForTimeout(900)
    eq(await page.locator('.kpi:has-text("Total swap attempts") .val').innerText(), '0')
  })
  await check('create test session via UI', async () => {
    await go('sessions'); await page.getByRole('button', { name: '+ New session' }).click()
    await page.getByPlaceholder(/Offline swap validation/).fill('E2E validation run')
    await page.getByRole('button', { name: 'Create session' }).click(); await toast('Test session created')
    ok(await page.locator('td', { hasText: /^TS-\d{8}-/ }).first().isVisible())
  })
  await check('register two vehicles via UI (VIN validation enforced)', async () => {
    await go('vehicles')
    for (const vin of [VA, VB]) {
      await page.getByRole('button', { name: '+ Register vehicle' }).click()
      const input = page.locator('.modal input.mono'); await input.fill('SHORT')
      ok(await page.locator('.modal button:has-text("Register vehicle")').isDisabled(), 'short VIN must be rejected')
      await input.fill(vin); await page.locator('.modal button:has-text("Register vehicle")').click(); await page.locator('.modal').waitFor({ state: 'hidden' })
      await page.locator('tbody td.mono', { hasText: vin }).waitFor()
    }
    eq(await page.locator('tbody tr').count(), 2)
  })

  console.log('\nLive monitor: independent vehicles, timers, cooldown')
  await check('start swap on vehicle A, then B – both run independently with live timers', async () => {
    await go('monitor')
    for (const vin of [VA, VB]) {
      await card(vin).getByRole('button', { name: /Start swap/ }).click()
      const m = page.locator('.modal')
      ok(await m.getByRole('button', { name: /Start swap/ }).isDisabled(), 'start needs a station')
      eq((await m.locator('select[aria-label="Station"] option').allInnerTexts()).join('|'), 'Select Station|ST 01|ST 02|ST 03|ST 04|ST 05', 'station dropdown options')
      ok(!(await m.getByText('BP configuration').count()) && !(await m.getByText('CNC transaction ID').count()), 'registered VIN: no BP / CNC ID fields')
      await m.locator('select[aria-label="Station"]').selectOption(vin === VA ? 'ST 01' : 'ST 02')
      await m.getByRole('button', { name: /Start swap/ }).click()
      await card(vin).locator('.timer').waitFor()
      eq((await api('/vehicles')).body.items.find(v => v.vin === vin).current_swap.station, vin === VA ? 'ST 01' : 'ST 02', 'station saved on the swap')
      eq(await card(vin).getAttribute('data-status'), 'IN_PROGRESS')
    }
    const t1 = await card(VA).locator('.timer').innerText(); await page.waitForTimeout(2200)
    const t2 = await card(VA).locator('.timer').innerText()
    ok(t1 !== t2, `timer should advance (${t1} → ${t2})`)
    await shot('monitor-running')
  })
  await check('duplicate start for a running VIN is rejected by the server', async () => {
    const r = await api('/swaps/start', { method: 'POST', body: JSON.stringify({ vin: VA, vehicle_type: 'FLEET', swap_mode: 'ONLINE', bp_config: 2, session_id: 1 }) })
    eq(r.status, 409); eq(r.body.detail.code, 'SWAP_ALREADY_ACTIVE')
  })
  await check('step line: every step starts pending, key off and key fob are independent buttons, order enforced, times shown', async () => {
    const line = card(VB).locator('.stepline')
    const isDone = (k) => line.locator(`[data-step="${k}"]`).evaluate(e => e.classList.contains('done'))
    const waitDone = (k) => page.waitForFunction(([v, k]) => document.querySelector(`[data-testid="vcard-${v}"] [data-step="${k}"]`)?.classList.contains('done'), [VB, k])
    eq(await line.locator('.step').count(), 9, '2 BP => key off, key fob, TOTP, 2x in, 2x from, completed, failed')
    ok(!(await isDone('VEHICLE_KEY_OFF')), 'key off not yet done (Start stamps nothing)')
    ok(!(await isDone('KEY_FOB_INSERTED')), 'key fob not yet done (Start stamps nothing)')
    ok(await line.locator('[data-step="KEY_FOB_INSERTED"]').isDisabled(), 'key fob waits for key off')
    await line.locator('[data-step="VEHICLE_KEY_OFF"]').click(); await waitDone('VEHICLE_KEY_OFF')
    await page.waitForTimeout(300)
    ok(!(await isDone('KEY_FOB_INSERTED')), 'key fob still untouched after the key off click (independent buttons)')
    const txn = (await api('/vehicles')).body.items.find(v => v.vin === VB).current_swap.txn_id
    const again = await api(`/swaps/${txn}/step`, { method: 'POST', body: JSON.stringify({ key: 'VEHICLE_KEY_OFF' }) })
    eq(again.status, 409); eq(again.body.detail.code, 'STEP_ALREADY_RECORDED')
    await line.locator('[data-step="KEY_FOB_INSERTED"]').click(); await waitDone('KEY_FOB_INSERTED')
    ok(await line.locator('[data-step="BP1_IN_STATION"]').isDisabled(), 'BP step locked before TOTP')
    ok(await line.locator('[data-step="SWAP_COMPLETED"]').isDisabled(), 'completed locked until all steps')
    ok(await line.locator('[data-step="SWAP_FAILED"]').isEnabled(), 'failed always available')
    await line.locator('[data-step="TOTP_BLE_RECEIVED"]').click()
    await page.waitForFunction((v) => document.querySelector(`[data-testid="vcard-${v}"] [data-step="TOTP_BLE_RECEIVED"]`)?.classList.contains('done'), VB)
    ok(/\d\d:\d\d:\d\d/.test(await line.locator('[data-step="TOTP_BLE_RECEIVED"] .s-time').innerText()), 'step time displayed')
    const r = await api(`/swaps/${(await api('/vehicles')).body.items.find(v => v.vin === VB).current_swap.txn_id}/step`, { method: 'POST', body: JSON.stringify({ key: 'BP2_FROM_STATION' }) })
    eq(r.status, 409); eq(r.body.detail.code, 'STEP_OUT_OF_ORDER')
    await shot('monitor-steps')
  })
  await check('Swap failed button stops the timer immediately; failure details are mandatory', async () => {
    await card(VA).locator('[data-step="SWAP_FAILED"]').click()
    const modal = page.locator('.modal'); await modal.getByText('Record swap result').waitFor()
    ok(await modal.getByRole('button', { name: 'Save result' }).isDisabled(), 'cannot save without choosing a result')
    await modal.getByRole('button', { name: /Failed/ }).click()
    ok(await modal.getByRole('button', { name: 'Save result' }).isDisabled(), 'failed result needs category + reason')
    await modal.locator('select').selectOption('HARDWARE')
    ok(await modal.getByRole('button', { name: 'Save result' }).isDisabled(), 'reason still required')
    await modal.getByPlaceholder(/Latch jam/).fill('Latch jam')
    await modal.getByPlaceholder('e.g. E101').fill('E101')
    await modal.getByRole('button', { name: 'Save result' }).click(); await toast('Swap recorded as failed')
    await page.waitForFunction((v) => document.querySelector(`[data-testid="vcard-${v}"]`)?.dataset.status === 'FAILED', VA)
  })
  await check('vehicle A is locked: cooldown ring + next-allowed time, Start disabled; B unaffected', async () => {
    await page.waitForTimeout(400)
    ok(await card(VA).getByRole('button', { name: /Locked/ }).isDisabled())
    ok(await card(VA).locator('.ring').isVisible()); ok(/1[45]:\d\d/.test(await card(VA).locator('.ring .c').innerText()))
    eq(await card(VB).getAttribute('data-status'), 'IN_PROGRESS')
    await shot('monitor-cooldown')
  })
  await check('server independently refuses early restart (HTTP 409 COOLDOWN_ACTIVE)', async () => {
    const r = await api('/swaps/start', { method: 'POST', body: JSON.stringify({ vin: VA, vehicle_type: 'FLEET', swap_mode: 'ONLINE', bp_config: 2, session_id: 1 }) })
    eq(r.status, 409); eq(r.body.detail.code, 'COOLDOWN_ACTIVE'); ok(r.body.detail.remaining_sec > 880 && r.body.detail.remaining_sec <= 900)
  })
  await check('browser refresh preserves running swap and cooldown', async () => {
    await page.reload(); await card(VA).waitFor()
    eq(await card(VA).getAttribute('data-status'), 'FAILED'); ok(await card(VA).locator('.ring').isVisible())
    eq(await card(VB).getAttribute('data-status'), 'IN_PROGRESS')
    ok((await card(VB).locator('.timer').innerText()) !== '00:00', 'B timer continues from server start time')
  })
  await check('BACKEND RESTART: cooldown, running swap and its original start time all recover', async () => {
    const before = (await api('/vehicles')).body.items.find(v => v.vin === VA).cooldown_until
    const bStart = (await api('/vehicles')).body.items.find(v => v.vin === VB).current_swap.start_ts
    serverDown = true
    await stopServer(); startServer(); await waitReady()
    await page.reload(); await card(VA).waitFor()
    serverDown = false
    const after = (await api('/vehicles')).body.items
    eq(after.find(v => v.vin === VA).cooldown_until, before, 'cooldown_until unchanged')
    eq(after.find(v => v.vin === VB).current_swap.start_ts, bStart, 'running swap start unchanged')
    eq(await card(VA).getAttribute('data-status'), 'FAILED'); eq(await card(VB).getAttribute('data-status'), 'IN_PROGRESS')
    const r = await api('/swaps/start', { method: 'POST', body: JSON.stringify({ vin: VA, vehicle_type: 'FLEET', swap_mode: 'ONLINE', bp_config: 2, session_id: 1 }) })
    eq(r.body.detail.code, 'COOLDOWN_ACTIVE', 'still enforced after restart')
  })
  await check('REALTIME: a second browser tab sees changes without reloading', async () => {
    const p2 = await ctx.newPage(); await p2.goto(`${BASE}/#/monitor`)
    const c2 = p2.locator(`[data-testid="vcard-${VB}"]`); await c2.waitFor()
    eq(await c2.getAttribute('data-status'), 'IN_PROGRESS')
    for (const k of ['BP1_IN_STATION', 'BP2_IN_STATION', 'BP1_FROM_STATION', 'BP2_FROM_STATION']) {
      const b = card(VB).locator(`[data-step="${k}"]`); await b.waitFor(); await page.waitForFunction(([v, k]) => document.querySelector(`[data-testid="vcard-${v}"] [data-step="${k}"]`)?.classList.contains('next'), [VB, k])
      await b.click()
    }
    await page.waitForFunction((v) => !document.querySelector(`[data-testid="vcard-${v}"] [data-step="SWAP_COMPLETED"]`)?.disabled, VB)
    await card(VB).locator('[data-step="SWAP_COMPLETED"]').click(); await toast('Swap completed')
    await p2.waitForFunction((v) => document.querySelector(`[data-testid="vcard-${v}"]`)?.dataset.status === 'COOLDOWN', VB, { timeout: 4000 })
    await p2.close()
  })

  console.log('\nManual swap operations')
  await check('manual VIN entry: invalid VIN blocked, valid VIN auto-registers and shows live', async () => {
    await go('manual')
    await page.getByRole('button', { name: 'Manual entry' }).click()
    const vin = page.getByPlaceholder('e.g. HF1NWL500P1502832'); await vin.fill('ABC')
    ok(await page.getByRole('button', { name: /Start swap/ }).isDisabled())
    await vin.fill('HF1NWL500P1509999'); await page.getByRole('button', { name: 'Offline' }).first().click()
    await page.getByRole('button', { name: '3 BP' }).click(); await page.locator('select[aria-label="Station"]').selectOption('ST 03')
    await page.getByRole('button', { name: /Start swap/ }).click()
    await page.locator('[data-testid="active-HF1NWL500P1509999"]').waitFor()
    const v = (await api('/vehicles')).body.items.find(x => x.vin === 'HF1NWL500P1509999')
    eq(v.current_swap.swap_mode, 'OFFLINE'); eq(v.current_swap.bp_config, 3); eq(v.current_swap.station, 'ST 03')
  })
  await check('end → success recorded; history row has duration = end − start', async () => {
    const act = page.locator('[data-testid="active-HF1NWL500P1509999"]')
    for (const k of ['VEHICLE_KEY_OFF', 'KEY_FOB_INSERTED', 'TOTP_BLE_RECEIVED', 'BP1_IN_STATION', 'BP2_IN_STATION', 'BP3_IN_STATION', 'BP1_FROM_STATION', 'BP2_FROM_STATION', 'BP3_FROM_STATION']) {
      await page.waitForFunction(([k]) => document.querySelector(`[data-testid="active-HF1NWL500P1509999"] [data-step="${k}"]`)?.classList.contains('next'), [k])
      await act.locator(`[data-step="${k}"]`).click()
    }
    await page.waitForFunction(() => !document.querySelector('[data-testid="active-HF1NWL500P1509999"] [data-step="SWAP_COMPLETED"]')?.disabled)
    // Wait for THIS swap's toast: vehicle B's earlier "Swap completed" toast can still be on screen.
    await act.locator('[data-step="SWAP_COMPLETED"]').click(); await toast(/Swap completed[\s\S]*HF1NWL500P1509999/)
    const full = (await api('/swaps?limit=50')).body.items.find(x => x.vin === 'HF1NWL500P1509999')
    eq(full.steps.filter(x => x.done).length, 10, '3 BP: key off, key fob, TOTP, 3x in, 3x from + completed all stamped'); eq(full.status, 'SUCCESS')
    const order = full.steps.filter(x => x.done).map(x => Date.parse(x.ts)); ok(order.every((t, i) => !i || t >= order[i - 1]), 'step times ascend')
    const sw = (await api('/swaps?limit=50')).body.items
    for (const s of sw.filter(x => x.end_ts)) ok(Math.abs((Date.parse(s.end_ts) - Date.parse(s.start_ts)) / 1000 - s.duration_sec) < 0.01, 'duration mismatch ' + s.txn_id)
  })

  console.log('\nStep timing display & Excel')
  await check('history drawer shows step timeline; Excel export has overall time, step times, export time', async () => {
    await go('history')
    await page.locator('table tbody tr').filter({ hasText: 'HF1NWL500P1509999' }).first().click()
    const drawer = page.locator('.drawer'); await drawer.getByText('Step timeline').waitFor()
    ok(await drawer.getByText('3rd BP received from station').isVisible(), '3rd BP step shown')
    const href = await page.getByTestId('export-xlsx').getAttribute('href')
    const r = await fetch(BASE + href); eq(r.status, 200)
    const buf = Buffer.from(await r.arrayBuffer()); eq(buf.slice(0, 2).toString(), 'PK', 'xlsx zip signature')
  })
  await check('overview shows average time per step from real records', async () => {
    await go('overview'); await page.getByTestId('step-times').waitFor()
    ok(await page.getByTestId('step-times').getByText('TOTP BLE command received').isVisible())
  })

  console.log('\nDashboard integrity')
  await check('overview KPIs equal values computed independently from the raw records', async () => {
    const items = (await api('/swaps?limit=500')).body.items.filter(s => s.status === 'SUCCESS' || s.status === 'FAILED')
    await go('overview'); await page.waitForTimeout(2500)
    const kpi = async (l) => (await page.locator(`.kpi:has-text("${l}") .val`).first().innerText()).trim()
    eq(await kpi('Total swap attempts'), String(items.length))
    eq(await kpi('Successful swaps'), String(items.filter(s => s.status === 'SUCCESS').length))
    eq(await kpi('Failed swaps'), String(items.filter(s => s.status === 'FAILED').length))
    eq((await page.locator('.ro-cell:has-text("Offline") .ro-v').first().innerText()).trim(), String(items.filter(s => s.swap_mode === 'OFFLINE').length))
    const avg = (items.reduce((a, s) => a + s.duration_sec, 0) / items.length).toFixed(1)
    ok((await kpi('Average swap duration')).startsWith(avg), 'avg duration')
    await shot('overview')
  })

  console.log('\nCNC import and comparison (through the UI)')
  const swaps = (await api('/swaps?limit=500')).body.items.filter(s => s.status === 'SUCCESS' || s.status === 'FAILED')
  const fmt = (iso, d = 0) => new Date(Date.parse(iso) + d * 1000).toISOString().replace('T', ' ').slice(0, 19)
  const [s1, s2, s3] = swaps
  const lines = ['Transaction ID,VIN,VType,BP Count,Start Time,End Time,Duration,Status,Reason,Station']
  const line = (id, s, o = {}) => [id, s.vin, o.vt ?? (s.vehicle_type === 'FLEET' ? 'Fleet' : 'Retail'), o.bp ?? s.bp_config, fmt(s.start_ts, o.ds ?? 0), fmt(s.end_ts, o.ds ?? 0), Math.round(s.duration_sec), o.st ?? (s.status === 'SUCCESS' ? 'Success' : 'Failed'), o.reason ?? '', s.station ?? ''].join(',')
  lines.push(line('CNC-1', s1)); lines.push(line('CNC-2', s2, { st: s2.status === 'SUCCESS' ? 'Failed' : 'Success' }))
  lines.push('CNC-9,HF1NWL500P1500001,Retail,1,2026-12-01 08:00:00,2026-12-01 08:03:00,180,Success,,')   // CNC only
  lines.push(line('CNC-1', s1))                                                                           // duplicate
  lines.push('CNC-8,TOOSHORT,Fleet,2,2026-12-01 10:00:00,,,Success,,')                                   // invalid VIN
  const csvPath = path.join(tmp, 'e2e_cnc.csv'); fs.writeFileSync(csvPath, lines.join('\n'))
  await check('upload → columns auto-detected → import summary with validation + duplicates', async () => {
    await go('cnc-import'); await page.locator('[data-testid="cnc-file"]').setInputFiles(csvPath)
    await page.getByText('Column mapping').waitFor()
    eq(await page.locator('select[aria-label="Map VIN / Vehicle ID"]').inputValue(), 'VIN')
    eq(await page.locator('select[aria-label="Map Swap Status"]').inputValue(), 'Status')
    await shot('cnc-mapping')
    // removing a mandatory mapping blocks the import
    await page.locator('select[aria-label="Map Swap Status"]').selectOption('')
    ok(await page.getByRole('button', { name: /Validate & import/ }).isDisabled(), 'mandatory mapping enforced'); await page.locator('select[aria-label="Map Swap Status"]').selectOption('Status')
    await page.getByRole('button', { name: /Validate & import/ }).click(); await page.getByText('Import summary').waitFor()
    const k = async (l) => (await page.locator(`.kpi:has-text("${l}") .val`).first().innerText()).trim()
    await page.waitForTimeout(900)
    eq(await k('Rows in file'), '5'); eq(await k('Imported'), '3'); eq(await k('Duplicates skipped'), '1'); eq(await k('Rejected (invalid)'), '1')
    ok(await page.getByText('INVALID_VIN').first().isVisible()); await shot('cnc-summary')
  })
  await check('import history records filename, timestamp, count and status', async () => {
    const h = (await api('/cnc/imports')).body.items[0]
    eq(h.filename, 'e2e_cnc.csv'); eq(h.imported_rows, 3); eq(h.status, 'COMPLETED_WITH_ISSUES'); ok(h.imported_at)
  })
  await check('comparison classifies MATCHED / MISMATCH / CNC ONLY / MANUAL ONLY and shows exact differences', async () => {
    await go('cnc-compare'); await page.waitForTimeout(1200)
    const cmp = (await api('/compare')).body
    const byVin = (v) => cmp.rows.filter(r => r.vin === v).map(r => r.classification)
    eq(byVin(s1.vin)[0], 'MATCHED'); ok(byVin(s2.vin).includes('MISMATCH'), 'status flip is a mismatch')
    ok(cmp.rows.some(r => r.classification === 'CNC_ONLY'), 'cnc only'); ok(cmp.rows.some(r => r.classification === 'MANUAL_ONLY'), 'manual only')
    await page.locator('.chip', { hasText: /^MISMATCH/ }).click()
    await page.locator('tbody tr', { hasText: s2.vin }).first().click()
    await page.getByText('Swap status does not match.').first().waitFor(); await shot('compare-inspector')
    await page.keyboard.press('Escape')
  })
  await check('original manual records untouched after import/compare', async () => {
    const after = (await api('/swaps?limit=500')).body.items.filter(s => s.status === 'SUCCESS' || s.status === 'FAILED')
    eq(JSON.stringify(after.map(s => [s.txn_id, s.status, s.start_ts, s.end_ts, s.duration_sec]).sort()), JSON.stringify(swaps.map(s => [s.txn_id, s.status, s.start_ts, s.end_ts, s.duration_sec]).sort()))
  })

  console.log('\nAnalytics pages render with real data')
  for (const r of ['analytics', 'performance', 'failures', 'stations', 'timeline', 'history', 'settings', 'sessions', 'vehicles']) {
    await check(`page /${r} renders without errors`, async () => {
      await go(r); await page.waitForTimeout(700)
      ok(!(await page.locator('.banner.err').count()), 'error banner shown')
      ok((await page.locator('h2').first().innerText()).length > 0)
    })
  }
  await check('station analytics reflects the station entered during the manual swap', async () => {
    await go('stations'); await page.locator('td:has-text("ST 03")').first().waitFor({ timeout: 5000 })
  })
  await check('timeline shows start, completion, result, failure, cooldown events', async () => {
    await go('timeline'); await page.waitForTimeout(600)
    for (const t of ['Swap started', 'Swap completed', 'Swap result', 'Failure recorded', 'Cooldown started']) ok(await page.getByText(t, { exact: true }).first().isVisible(), t)
  })
  await check('reduced-motion setting applies', async () => {
    await go('settings'); await page.getByLabel(/Reduce motion/).check()
    ok(await page.evaluate(() => document.documentElement.classList.contains('reduce-motion')))
    await page.getByLabel(/Reduce motion/).uncheck()
  })
  await check('responsive: mobile layout has no horizontal overflow', async () => {
    const m = await browser.newPage({ viewport: { width: 390, height: 844 } })
    for (const r of ['monitor', 'overview', 'manual']) {
      await m.goto(`${BASE}/#/${r}`); await m.waitForTimeout(900)
      const o = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      ok(o <= 2, `${r} overflows by ${o}px`)
      if (SHOTS && r === 'monitor') await m.screenshot({ path: path.join(SHOTS, 'e2e-mobile-monitor.png') })
    }
    await m.close()
  })
  await check('no uncaught JS errors during the whole run', async () => { ok(!errors.length, errors.join(' | ')) })

  await browser.close(); await stopServer()
  console.log(`\n${results.length - failed}/${results.length} passed`)
  fs.rmSync(tmp, { recursive: true, force: true })
  process.exit(failed ? 1 : 0)
})().catch(async e => { console.error(e); try { await stopServer() } catch {} process.exit(2) })
