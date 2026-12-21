/* BP configuration is edited in ONE place (Vehicle Management) and every screen follows, live, without a reload.
 *   node e2e/bp_sync.js      (throw-away database; needs the frontend built) */
const { chromium } = require('playwright')
const { spawn } = require('child_process')
const fs = require('fs'), os = require('os'), path = require('path')

const PORT = 8025, BASE = `http://127.0.0.1:${PORT}`, VIN = 'HF1NWL500P1507777'
const tmp = fs.mkdtempSync(path.join(process.env.E2E_TMP || os.tmpdir(), 'sixds-bp-'))
const env = { ...process.env, SIXDS_DB: path.join(tmp, 'b.db'), SIXDS_DATA_DIR: tmp, SIXDS_AUTH: '0' }
// History made "an hour ago" with the backend's in-process test clock (so the vehicle is out of its 900 s cooldown):
// a 1 BP vehicle with one finished swap at ST 01. The server below then runs on the real clock.
const seed = require('child_process').execFileSync(process.env.PYEXE || 'python3', ['-c', `
from fastapi.testclient import TestClient
from app import clock
from app.main import app
clock.set_test_offset(-3600)
with TestClient(app) as c:
    sid = c.post('/api/sessions', json={'testing_date': '2026-12-21', 'engineer': 'e2e', 'scope': 'BP sync'}).json()['id']
    assert c.post('/api/vehicles', json={'vin': '${VIN}', 'vehicle_type': 'FLEET', 'swap_mode': 'ONLINE', 'bp_config': 1}).status_code == 201
    s = c.post('/api/swaps/start', json={'vin': '${VIN}', 'vehicle_type': 'FLEET', 'swap_mode': 'ONLINE', 'bp_config': 1, 'session_id': sid, 'station': 'ST 01'}).json()
    for k in ['VEHICLE_KEY_OFF', 'KEY_FOB_INSERTED', 'TOTP_BLE_RECEIVED', 'BP1_IN_STATION', 'BP1_FROM_STATION']:
        assert c.post(f"/api/swaps/{s['txn_id']}/step", json={'key': k}).status_code == 200
    assert c.post(f"/api/swaps/{s['txn_id']}/end", json={'result': 'SUCCESS'}).status_code == 200
    print(s['txn_id'])
`], { cwd: path.join(__dirname, '..', 'backend'), env }).toString().trim().split(/\r?\n/).pop()
const server = spawn(process.env.PYEXE || 'python3', ['-m', 'uvicorn', 'app.main:app', '--port', String(PORT), '--log-level', 'warning'],
  { cwd: path.join(__dirname, '..', 'backend'), stdio: 'inherit', env })
let passed = 0, failed = 0
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed') }
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || 'expected equal'}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`) }
async function check(name, fn) { try { await fn(); passed++; console.log('  ✓', name) } catch (e) { failed++; console.log('  ✗', name, '\n     ', e.message.split('\n')[0]) } }
const api = async (p, o = {}) => { const r = await fetch(BASE + '/api' + p, { headers: { 'content-type': 'application/json' }, ...o, body: o.body && JSON.stringify(o.body) }); return { status: r.status, body: await r.json().catch(() => null) } }

;(async () => {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + '/api/health')).ok) break } catch {} await new Promise(r => setTimeout(r, 250)) }
  const s1 = { txn_id: seed }

  const browser = await chromium.launch(process.argv.includes('--gpu') ? { args: ['--use-angle=d3d11', '--enable-gpu'] } : {})
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const errors = []
  const watcher = (p) => { p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/409|WebSocket/.test(m.text())) errors.push(m.text()) }) }
  const mon = await ctx.newPage(); watcher(mon)
  await mon.goto(BASE + '/#/monitor'); await mon.waitForLoadState('networkidle')
  await mon.locator('select[aria-label="Deck station"]').selectOption('ST 01'); await mon.waitForTimeout(600)
  const packs = () => mon.locator('.sp-vbtn', { hasText: VIN }).locator('.bp-icons i').count()

  console.log('\nVehicle Management is the single source of the BP configuration')
  await check('before: Swap Hub station panel shows 1 pack for the 1 BP vehicle', async () => {
    await mon.locator('.sp-vbtn', { hasText: VIN }).waitFor(); eq(await packs(), 1)
  })
  await check('Vehicle Management → Edit → 3 BP → Save changes', async () => {
    const vm = await ctx.newPage(); watcher(vm)
    await vm.goto(BASE + '/#/vehicles'); await vm.waitForLoadState('networkidle')
    await vm.locator('tbody tr', { hasText: VIN }).getByRole('button', { name: 'Edit' }).click()
    const m = vm.locator('.modal'); await m.getByRole('button', { name: '3 BP' }).click()
    await m.getByRole('button', { name: 'Save changes' }).click(); await m.waitFor({ state: 'hidden' })
    await vm.locator('tbody tr', { hasText: VIN }).getByText('3 BP').first().waitFor({ timeout: 5000 })
    await vm.close()
  })
  await check('the other open tab (Live Swap Monitor) updates to 3 packs without a reload', async () => {
    await mon.waitForFunction((vin) => [...document.querySelectorAll('.sp-vbtn')].find((b) => b.textContent.includes(vin))?.querySelectorAll('.bp-icons i').length === 3, VIN, { timeout: 8000 })
  })
  await check('API: vehicle and station map both report 3 BP', async () => {
    const v = (await api('/vehicles')).body.items.find((x) => x.vin === VIN); eq(v.bp_config, 3); eq(v.display_bp, 3)
    const st = (await api('/station-map')).body.stations.find((s) => s.station === 'ST 01'); eq(st.vehicles.find((x) => x.vin === VIN).bp, 3)
  })
  await check('the next swap from the card runs as 3 BP (11 step buttons, 3 BP in Live Swap Activity)', async () => {
    const card = mon.locator(`[data-testid="vcard-${VIN}"]`)
    await card.getByRole('button', { name: /Start swap/ }).click()
    const m = mon.locator('.modal'); await m.locator('select[aria-label="Station"]').selectOption('ST 01'); await m.getByRole('button', { name: /Start swap/ }).click()
    await card.locator('.timer').waitFor(); eq(await card.locator('.stepline .step').count(), 11)
    await mon.locator('.sp-vbtn', { hasText: VIN }).click()
    await mon.locator(`[data-testid="activity-${VIN}"] .sa-meta`).waitFor(); ok(/3 BP/.test(await mon.locator(`[data-testid="activity-${VIN}"] .sa-meta`).innerText()))
  })
  await check('history is not rewritten: the earlier swap is still a 1 BP swap', async () => {
    eq((await api(`/swaps/${s1.txn_id}`)).body.bp_config, 1)
  })
  await check('changing BP during a running swap is refused with a clear message', async () => {
    const r = await api(`/vehicles/${VIN}`, { method: 'PATCH', body: { bp_config: 2 } }); eq(r.status, 409); ok(/Finish it/.test(r.body.detail.message))
  })
  await check('failed swap → 15-minute lock shown in Live Swap Activity, refused by the server, kept after a reload', async () => {
    const txn = (await api('/vehicles')).body.items.find((x) => x.vin === VIN).current_swap.txn_id
    eq((await api(`/swaps/${txn}/end`, { method: 'POST', body: { result: 'FAILED', failure: { category: 'HARDWARE', reason: 'e2e latch jam', error_code: 'E101', description: 'd' } } })).status, 200)
    const left = mon.locator(`[data-testid="activity-${VIN}"] [data-testid="cooldown-left"]`)
    await left.waitFor({ timeout: 8000 }); ok(/^1[45]:\d\d left$/.test(await left.innerText()), await left.innerText())
    const r = await api('/swaps/start', { method: 'POST', body: { vin: VIN, vehicle_type: 'FLEET', swap_mode: 'ONLINE', bp_config: 3, session_id: 1, station: 'ST 01' } })
    eq(r.status, 409); eq(r.body.detail.code, 'COOLDOWN_ACTIVE')
    await mon.reload(); await mon.waitForLoadState('networkidle')
    await mon.locator('select[aria-label="Deck station"]').selectOption('ST 01'); await mon.locator('.sp-vbtn', { hasText: VIN }).click()
    await left.waitFor({ timeout: 8000 }); ok(/^1[45]:\d\d left$/.test(await left.innerText()))
    ok(await mon.locator(`[data-testid="activity-${VIN}"] button`, { hasText: 'Cooldown' }).isDisabled())
  })
  await check('no uncaught browser errors', async () => ok(!errors.length, errors.join(' | ')))
  await browser.close(); server.kill('SIGTERM')
  fs.rmSync(tmp, { recursive: true, force: true })
  console.log(`\n${passed}/${passed + failed} passed`); process.exit(failed ? 1 : 0)
})().catch((e) => { console.error(e); server.kill(); process.exit(1) })
