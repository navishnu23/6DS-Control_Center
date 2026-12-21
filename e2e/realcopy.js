/* Production-mode check against a COPY of a real database.   Usage:  node e2e/realcopy.js <path-to-sixds.db> [--gpu]
 * - The given database is only read (SQLite online backup into a temp folder); it is never opened for writing.
 * - Temporary Admin/Engineer/Viewer test accounts with random passwords are added to the COPY only.
 * - The server runs with SIXDS_ENV=production (docs off, Secure cookies, file logging), then the copy is deleted.
 * Needs: python (PYEXE), node + playwright, built frontend. */
const { chromium, devices } = require('playwright')
const { spawn, execFileSync } = require('child_process')
const crypto = require('crypto'), fs = require('fs'), os = require('os'), path = require('path')

const SRC = process.argv[2]
if (!SRC || !fs.existsSync(SRC)) { console.error('usage: node e2e/realcopy.js <path-to-sixds.db>'); process.exit(2) }
const PY = process.env.PYEXE || 'python3', PORT = 8021, BASE = `http://localhost:${PORT}`
const backendDir = path.join(__dirname, '..', 'backend')
const tmp = fs.mkdtempSync(path.join(process.env.E2E_TMP || os.tmpdir(), 'sixds-copy-'))
const DB = path.join(tmp, 'sixds.db')
const pw = () => 'T-' + crypto.randomBytes(12).toString('base64url') + '!9'
const ACC = { ADMIN: ['zz_test_admin', pw()], ENGINEER: ['zz_test_eng', pw()], VIEWER: ['zz_test_view', pw()] }
let server, passed = 0, failed = 0
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed') }
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || 'expected equal'}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`) }
async function check(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name) } catch (e) { failed++; console.log('  ✗', name, '\n     ', e.message.split('\n')[0]) }
}
const py = (code, env = {}) => execFileSync(PY, ['-c', code], { cwd: backendDir, env: { ...process.env, SIXDS_DB: DB, SIXDS_DATA_DIR: tmp, ...env } }).toString().trim()
const counts = (file) => JSON.parse(py(`import json,sys; from app import backup; print(json.dumps(backup.verify(r'''${file}''')))`))

;(async () => {
  console.log(`\nCopy of ${SRC}`)
  // 1. consistent read-only copy
  py(`import sqlite3; s=sqlite3.connect('file:'+r'''${path.resolve(SRC)}'''.replace('\\\\','/')+'?mode=ro', uri=True); d=sqlite3.connect(r'''${DB}'''); s.backup(d); d.close(); s.close()`)
  const src = counts(path.resolve(SRC)), before = counts(DB)
  await check('copy is identical to the source (integrity + every table count)', async () => {
    eq(before.integrity, 'ok'); eq(JSON.stringify(before.counts), JSON.stringify(src.counts), 'table counts')
    console.log(`      vehicles=${before.counts.vehicles}, swaps=${before.counts.swaps}, swap_events=${before.counts.swap_events}, schema=${before.schema_version}`)
  })
  // 2. temporary accounts in the copy only (passwords never printed)
  py(`import os; from app import auth, db
db.init_db(); c=db.connect()
for role in ('ADMIN','ENGINEER','VIEWER'):
    auth.create_user(c, 'realcopy-test', os.environ['U_'+role], os.environ['P_'+role], role)
c.close()`, Object.fromEntries(Object.entries(ACC).flatMap(([r, [u, p]]) => [['U_' + r, u], ['P_' + r, p]])))

  server = spawn(PY, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(PORT), '--log-level', 'warning'],
    { cwd: backendDir, stdio: 'inherit', env: { ...process.env, SIXDS_ENV: 'production', SIXDS_AUTH: '1', SIXDS_DB: DB, SIXDS_DATA_DIR: tmp,
      SIXDS_BACKUP_DIR: path.join(tmp, 'backups'), SIXDS_BACKUP_HOURS: '0', SIXDS_ADMIN_PASSWORD: '' } })
  for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + '/api/health')).ok) break } catch {} await new Promise(r => setTimeout(r, 250)) }

  const browser = await chromium.launch(process.argv.includes('--gpu') ? { args: ['--use-angle=d3d11', '--enable-gpu'] } : {})
  const errors = []
  const signIn = async (ctx, role) => {
    const page = await ctx.newPage()
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/401|403|409|WebSocket connection/.test(m.text())) errors.push(m.text()) })
    await page.goto(BASE + '/#/overview'); await page.locator('form[aria-label="Sign in"]').waitFor()
    await page.locator('input[name=username]').fill(ACC[role][0]); await page.locator('input[name=password]').fill(ACC[role][1])
    await page.getByRole('button', { name: 'Sign in' }).click(); await page.locator('.topbar').waitFor({ timeout: 10000 })
    return page
  }
  const H = { origin: BASE }

  console.log('\nProduction settings')
  await check('API docs and schema are not served in production', async () => {
    for (const p of ['/docs', '/redoc', '/openapi.json']) { const r = await fetch(BASE + p); const t = await r.text(); ok(r.status === 404 || !/swagger|redoc|"openapi"/i.test(t), p) }
  })
  await check('the database file and data folder cannot be downloaded', async () => {
    for (const p of ['/sixds.db', '/data/sixds.db', '/backend/data/sixds.db', '/initial-admin-password.txt', '/../backend/data/sixds.db'])
      ok(!(await (await fetch(BASE + p)).text()).startsWith('SQLite format'), p)
  })
  await check('every data API refuses requests without a session', async () => {
    for (const p of ['/api/vehicles', '/api/swaps', '/api/settings', '/api/users', '/api/audit']) eq((await fetch(BASE + '/api' + p.slice(4))).status, 401, p)
  })

  console.log('\nAdmin on the real data')
  const actx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const a = await signIn(actx, 'ADMIN')
  await check('session cookie is Secure + HttpOnly + SameSite=Strict', async () => {
    const c = (await actx.cookies()).find((x) => x.name === 'sixds_session'); ok(c && c.secure && c.httpOnly && c.sameSite === 'Strict', JSON.stringify(c && { s: c.secure, h: c.httpOnly, ss: c.sameSite }))
  })
  await check('vehicle and swap counts through the API equal the database', async () => {
    eq((await (await a.request.get(BASE + '/api/vehicles')).json()).items.length, before.counts.vehicles, 'vehicles')
    eq((await (await a.request.get(BASE + '/api/swaps?limit=1')).json()).total, before.counts.swaps, 'swaps')
  })
  await check('settings do not reveal server paths in production', async () => {
    const s = await (await a.request.get(BASE + '/api/settings')).json(); ok(!('db_path' in s) && !JSON.stringify(s).includes(tmp), 'path leaked')
  })
  await check('admin can open users and audit, and change a threshold', async () => {
    eq((await a.request.get(BASE + '/api/users')).status(), 200); eq((await a.request.get(BASE + '/api/audit')).status(), 200)
    eq((await a.request.put(BASE + '/api/settings', { headers: H, data: { review_window_sec: 600 } })).status(), 200)
  })
  await check('history page lists the real swaps; monitor shows every registered VIN', async () => {
    await a.goto(BASE + '/#/history'); await a.waitForLoadState('networkidle'); await a.locator('table tbody tr').first().waitFor({ timeout: 10000 })
    await a.goto(BASE + '/#/monitor'); await a.waitForLoadState('networkidle')
    await a.locator('[data-testid^="vcard-"]').first().waitFor({ timeout: 10000 })
    eq(await a.locator('[data-testid^="vcard-"]').count(), before.counts.vehicles, 'vehicle cards')
  })
  await check('3D fleet deck renders with the station dropdown ST 01 – ST 05', async () => {
    const opts = await a.locator('select.st-select option').allInnerTexts()
    for (const s of ['ST 01', 'ST 02', 'ST 03', 'ST 04', 'ST 05']) ok(opts.some((o) => o.includes(s)), s)
    ok(await a.locator('canvas').count() >= 1 || await a.locator('.node2d').count() >= 1, '3D canvas or 2D fallback')
  })
  await check('browser refresh keeps the session', async () => {
    await a.reload(); await a.locator('.topbar').waitFor({ timeout: 10000 }); ok(await a.locator('.role-chip.r-ADMIN').first().isVisible())
  })

  console.log('\nEngineer and Viewer on the real data')
  const ectx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const e = await signIn(ectx, 'ENGINEER')
  await check('engineer cannot open users/audit or change settings', async () => {
    eq((await e.request.get(BASE + '/api/users')).status(), 403); eq((await e.request.get(BASE + '/api/audit')).status(), 403)
    eq((await e.request.put(BASE + '/api/settings', { headers: H, data: { review_window_sec: 600 } })).status(), 403)
  })
  await check('engineer sees the swap controls', async () => {
    await e.goto(BASE + '/#/sessions'); await e.getByRole('button', { name: '+ New session' }).waitFor({ timeout: 10000 })
  })
  const vctx = await browser.newContext({ ...devices['iPhone 13'] })
  const v = await signIn(vctx, 'VIEWER')
  await check('viewer (phone size) sees the real data read-only and every write is refused', async () => {
    eq((await (await v.request.get(BASE + '/api/vehicles')).json()).items.length, before.counts.vehicles)
    await v.goto(BASE + '/#/monitor'); await v.waitForLoadState('networkidle'); ok(await v.locator('.ro-banner').isVisible(), 'banner')
    eq(await v.locator('.w-only:visible').count(), 0, 'write controls')
    eq((await v.request.post(BASE + '/api/sessions', { headers: H, data: { testing_date: '2026-12-20', engineer: 'x', scope: 'x' } })).status(), 403)
  })
  await check('no uncaught errors in the browser', async () => ok(!errors.length, errors.slice(0, 2).join(' | ')))
  await browser.close()
  server.kill('SIGTERM'); await new Promise((r) => server.once('exit', r))

  await check('records unchanged after the run (only the temporary test accounts and their audit lines were added)', async () => {
    const after = counts(DB)
    for (const t of ['vehicles', 'swaps', 'swap_events', 'test_sessions', 'cnc_imports', 'cnc_records', 'comparison_reviews'])
      eq(after.counts[t], before.counts[t], t)
    eq(after.integrity, 'ok')
  })
  await check('source database untouched', async () => eq(JSON.stringify(counts(path.resolve(SRC)).counts), JSON.stringify(src.counts)))
  fs.rmSync(tmp, { recursive: true, force: true })
  console.log(`\n${passed}/${passed + failed} passed  (temporary copy deleted)`)
  process.exit(failed ? 1 : 0)
})().catch((e) => { console.error(e); try { server && server.kill() } catch {} process.exit(1) })
