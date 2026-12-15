import assert from 'node:assert/strict'
import { readFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { createServer, loadEnv } from 'vite'
import { PGlite } from '../work/proofreading-test-tools/node_modules/@electric-sql/pglite/dist/index.js'
import { chromium } from '../work/proofreading-test-tools/node_modules/playwright-core/index.mjs'
import { createProofHandler } from '../supabase/functions/proofreading/service.js'
import { PDFDocument } from 'pdf-lib'
import { CFB, utils, write } from 'xlsx'
import { sha256 } from '../sha256.js'
import { waitForProofOwner } from './proofreading-owner-session.mjs'

const owner = '239e24f3-ace2-41d0-8500-767ac638e3b6'
const ownerLogin = { id: owner, email: 'review-owner@example.test' }
const fakeSession = {
  user: ownerLogin, access_token: 'local-owner-jwt', refresh_token: 'local-refresh',
  expires_at: Math.floor(Date.now() / 1000) + 3600,
}
const hosted = process.env.PROOF_TEST_HOSTED === '1'
const deployed = process.env.PROOF_TEST_BASE_URL ? new URL(process.env.PROOF_TEST_BASE_URL) : undefined
assert.ok(!deployed || (deployed.protocol === 'https:' && !deployed.username && !deployed.password
  && !deployed.search && !deployed.hash), 'Use an HTTPS Studio URL.')
const testPort = hosted ? 5173 : Number(process.env.PROOF_TEST_PORT || 5174)
const pages = Number(process.env.PROOF_TEST_PAGES || 2)
assert.ok(Number.isInteger(pages) && pages >= 2 && pages <= 500)
const fullSize = pages >= 100
const base = deployed?.href.replace(/\/$/, '') ?? 'http://127.0.0.1:' + testPort
const origin = new URL(base).origin
const pretty = (step) => console.log(step)
const db = hosted ? undefined : new PGlite()
const stored = new Map()
const disconnected = new WeakSet()
const bucket = 'studio-proof-private'
const resultDir = await mkdtemp(resolve(deployed ? tmpdir() : 'work', 'proofreading-test-'))
const fixtures = resolve(resultDir, 'input')
let vite, browser
let visibleError
let failRevisionUpload = false
let revisionChunksBeforeFailure = 0
let failCleanup = false
let supportsHostedRevisions = !hosted

async function fakeSupabase(url, options = {}) {
  const path = new URL(url).pathname
  if (path === '/auth/v1/user') {
    return options.headers.Authorization === 'Bearer local-owner-jwt'
      ? Response.json(ownerLogin) : Response.json({}, { status: 401 })
  }
  const rpc = path.match(/^\/rest\/v1\/rpc\/(studio_proof_command|studio_proof_edit|studio_proof_revision)$/)?.[1]
  if (rpc) {
    const { p_action, p_owner, p_task, p_invite, p_window, p_data } = JSON.parse(options.body)
    try {
      const result = await db.query(
        'select public.' + rpc + '($1,$2,$3,$4,$5,$6) as result',
        [p_action, p_owner, p_task, p_invite, p_window, p_data],
      )
      return Response.json(result.rows[0].result)
    } catch (error) {
      if (!/^PT4/.test(error.code ?? '') && error.code !== '23505') {
        console.error('DB', p_action, error.code, error.message, error.where)
      }
      return Response.json({ code: error.code, message: error.message }, { status: 400 })
    }
  }
  const prefix = '/storage/v1/object/' + bucket
  if (!path.startsWith(prefix)) return Response.json({}, { status: 404 })
  if (options.method === 'DELETE') {
    if (failCleanup) {
      failCleanup = false
      return Response.json({ message: 'Synthetic storage outage' }, { status: 503 })
    }
    for (const key of JSON.parse(options.body).prefixes) {
      await db.query('delete from storage.objects where bucket_id=$1 and name=$2', [bucket, key])
      stored.delete(key)
    }
    return Response.json([])
  }
  const name = path.slice(prefix.length + 1)
  if (options.method === 'POST') {
    if (stored.has(name)) return Response.json({}, { status: 409 })
    stored.set(name, options.body)
    await db.query('insert into storage.objects values ($1,$2)', [bucket, name])
    return Response.json({})
  }
  return stored.has(name) ? new Response(stored.get(name)) : new Response(null, { status: 404 })
}

async function createFixture(page) {
  await mkdir(resolve(fixtures, 'portraits'), { recursive: true })
  await mkdir(resolve(fixtures, 'logos'), { recursive: true })
  const workbook = utils.book_new()
  const generated = Array.from({ length: pages - 2 }, (_, index) => {
    const serial = String(index + 3).padStart(3, '0')
    return ['Synthetic Student ' + serial,'Test Company','Analyst','Software','12 LPA','MBA','Finance',
      'Pune','Test College','2025-27',serial]
  })
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([
    ['Name','Company','Profile','Sector','Package','Course','Specialization','Native City','Grad College','Batch','Roll No'],
    ['Avery Test','Test Company','Analyst','Software','12 LPA','MBA','Finance','Pune','Test College','2025-27','001'],
    ['Blair Test','Test Company','Associate','Software','11 LPA','MBA','Finance','Pune','Test College','2025-27','002'],
    ...generated,
  ]), 'Placements')
  const hiddenData = ['Private synthetic check','Visible in proof']
  hiddenData[25] = 'Wide hidden column value'
  const hiddenSheet = utils.aoa_to_sheet([hiddenData])
  hiddenSheet['!cols'] = Array.from({ length: hiddenData.length }, (_, index) => ({ hidden: index === 25 }))
  utils.book_append_sheet(workbook, hiddenSheet, 'Hidden sample')
  workbook.Workbook = { Sheets: [{ Hidden: 0 }, { Hidden: 1 }] }
  const archive = CFB.read(write(workbook, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer' })
  const placementSheet = CFB.find(archive, 'sheet1.xml')
  const xml = Buffer.from(placementSheet.content).toString('utf8')
    .replace(/<dimension ref="[^"]+"/, '<dimension ref="A1:XFD1048576"')
    .replace('</sheetData>', '<row r="1048576"><c r="XFC1048576" s="0"/>' +
      '<c r="XFD1048576" t="inlineStr"><is><t xml:space="preserve"> </t></is></c></row></sheetData>')
  placementSheet.content = Buffer.from(xml)
  placementSheet.size = placementSheet.content.length
  await writeFile(resolve(fixtures, 'test.xlsx'), CFB.write(archive, { fileType: 'zip', type: 'buffer' }))
  await page.goto(base + '/')
  for (const [name, color, folder, seed] of [
    ['Avery Test', '#266499', 'portraits'], ['Blair Test', '#ae5448', 'portraits'],
    ['Test Company', '#268d5e', 'logos'], ['Replacement', '#7453af', '.'],
    ...generated.map(([name], index) => [name, '#266499', 'portraits', index + 1]),
  ]) {
    const png = await page.evaluate(({ shade, seed, fullSize }) => {
      const canvas = document.createElement('canvas')
      if (seed && fullSize) {
        const width = 520, height = 640
        canvas.width = width + 30
        canvas.height = height + 30
        const ctx = canvas.getContext('2d')
        const pixels = ctx.createImageData(width, height)
        let state = Math.imul(seed, 2246822519)
        for (let i = 0; i < pixels.data.length; i += 4) {
          state ^= state << 13
          state ^= state >>> 17
          state ^= state << 5
          const shade = (state >>> 16) & 255
          pixels.data[i] = shade
          pixels.data[i+1] = (3 * shade + ((state >>> 8) & 255)) >> 2
          pixels.data[i+2] = (3 * shade + (state & 255)) >> 2
          pixels.data[i+3] = 255
        }
        ctx.putImageData(pixels, 15, 15)
        return canvas.toDataURL('image/png').split(',')[1]
      }
      canvas.width = 160
      canvas.height = 200
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = shade
      ctx.fillRect(30, 20, 100, 160)
      ctx.fillStyle = 'white'
      ctx.fillRect(55, 55, 50, 52)
      if (seed) {
        ctx.fillStyle = 'black'
        ctx.font = 'bold 20px sans-serif'
        ctx.fillText(String(seed), 53, 85)
      }
      return canvas.toDataURL('image/png').split(',')[1]
    }, { shade: color, seed, fullSize })
    await writeFile(resolve(fixtures, folder, name + '.png'), Buffer.from(png, 'base64'))
  }
  await page.locator('#workbook').setInputFiles(resolve(fixtures, 'test.xlsx'))
  await page.locator('#cutoff').fill('12th December 2026')
  await page.locator('#portraitSources input[type=file]').setInputFiles(resolve(fixtures, 'portraits'))
  await page.locator('#logoSource input[type=file]').setInputFiles(resolve(fixtures, 'logos'))
  await page.getByRole('button', { name: 'Check and build PDF' }).click()
  const pdfDownload = page.waitForEvent('download', { timeout: 240000 })
  await page.locator('#pdf').click({ timeout: 240000 })
  await (await pdfDownload).saveAs(resolve(fixtures, 'local.pdf'))
  const manifestDownload = page.waitForEvent('download')
  await page.locator('#manifest').click()
  await (await manifestDownload).saveAs(resolve(fixtures, 'local.json'))
  console.log('Studio generated', pages, 'synthetic pages,',
    ((await readFile(resolve(fixtures, 'local.pdf'))).length / 1048576).toFixed(1), 'MiB.')
}

const handler = createProofHandler({ url: 'https://provider.example.test', key: 'local-service', origins: [origin], fetcher: fakeSupabase })

async function context() {
  const result = await browser.newContext({ acceptDownloads: true })
  await result.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined }) })
  // Specific fixture routes below take precedence. All other Supabase traffic stays blocked in this mode.
  if (deployed && !hosted) await result.route('https://*.supabase.co/**', (route) => route.abort('blockedbyclient'))
  if (!hosted) await result.route('**/auth/v1/token?*', (route) => route.fulfill({ json: fakeSession }))
  await result.route('**/functions/v1/proofreading', async (route) => {
    if (disconnected.has(result)) { await route.abort('internetdisconnected'); return }
    const request = route.request()
    if (failRevisionUpload && request.headers()['x-proof-upload']?.includes('/revisions/') && revisionChunksBeforeFailure-- === 0) {
      failRevisionUpload = false
      await route.abort('connectionreset')
      return
    }
    if (hosted) { await route.continue(); return }
    const resp = await handler(new Request(request.url(), {
      method: request.method(), headers: request.headers(), body: request.postDataBuffer(),
    }))
    if (resp.status >= 400 && process.env.PROOF_TEST_VERBOSE) {
      const body = request.headers()['content-type']?.includes('json') ? request.postDataJSON() : {}
      console.log('Fixture request:', body.action || request.method(), resp.status, (await resp.clone().json().catch(() => ({}))).message)
    }
    await route.fulfill({ status: resp.status, headers: Object.fromEntries(resp.headers), body: Buffer.from(await resp.arrayBuffer()) })
  })
  result.on('page', (page) => page.on('pageerror', (error) => { visibleError = error.message; console.error('Browser:', error.message) }))
  return result
}

async function upload(page, label, fromStudio = false) {
  await page.getByLabel('Task label').fill(label)
  if (!fromStudio) {
    await page.getByLabel('Studio PDF').setInputFiles(resolve(fixtures, 'local.pdf'))
    await page.getByLabel('Original Excel').setInputFiles(resolve(fixtures, 'test.xlsx'))
    await page.getByLabel('Page manifest').setInputFiles(resolve(fixtures, 'local.json'))
  }
  await page.getByRole('button', { name: 'Check files' }).click()
  await page.getByRole('button', { name: 'Upload and open proof' }).click()
  await page.getByRole('button', { name: 'Share task' }).waitFor({ timeout: 240000 })
}

async function invite(page, role) {
  await page.getByRole('button', { name: 'Share task', exact: true }).click()
  const input = page.getByLabel('Generated invitation link')
  const before = await input.inputValue()
  await page.getByRole('button', { name: 'Create ' + role + ' link' }).click()
  await input.waitFor()
  await page.waitForFunction((previous) =>
    document.querySelector('[aria-label="Generated invitation link"]')?.value !== previous, before)
  return input.inputValue()
}

async function waitForReview(page) {
  await page.getByLabel('Placement page 1').waitFor()
}

async function verifyWorkbookDownload(page) {
  await page.getByRole('button', { name: 'Workbook', exact: true }).click()
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download Excel' }).click()
  const download = await downloading
  assert.equal(download.suggestedFilename(), 'Original workbook.xlsx')
  assert.deepEqual(await readFile(await download.path()), await readFile(resolve(fixtures, 'test.xlsx')))
}

async function activity(page) {
  const activity = page.locator('.proof-activity')
  if (!await activity.evaluate((details) => details.open)) await activity.getByText('All review activity', { exact: true }).click()
  return activity.locator('.proof-timeline')
}

async function assertPageFits(page) {
  const pdf = await page.getByLabel('Placement page 1').boundingBox()
  const stage = await page.locator('.proof-stage').boundingBox()
  assert.ok(pdf && stage && pdf.y >= stage.y && pdf.y + pdf.height <= stage.y + stage.height + 1)
  assert.ok(pdf.y + pdf.height <= page.viewportSize().height + 1)
}

async function saveCompletion(page, kind, filename) {
  await page.getByRole('button', { name: 'Share task', exact: true }).click()
  await page.getByRole('button', { name: kind }).click()
  const save = page.getByRole('button', { name: 'Save completion PDF' })
  try { await save.waitFor({ timeout: hosted || fullSize ? 180000 : 30000 }) }
  catch (error) {
    console.error('Completion statuses:', await page.locator('[role=status]').allTextContents())
    throw error
  }
  assert.equal(await page.getByRole('button', { name: 'Complete task and delete working files' }).count(), 0)
  const downloading = page.waitForEvent('download')
  await save.click()
  const download = await downloading
  const path = resolve(resultDir, filename)
  await download.saveAs(path)
  await page.locator('.proof-receipt input[type=file]').setInputFiles(resolve(fixtures, 'local.pdf'))
  await page.getByText('That file does not match the completion PDF.', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Complete task and delete working files' }).count(), 0)
  await page.locator('.proof-receipt input[type=file]').setInputFiles(path)
  await page.getByRole('button', { name: 'Complete task and delete working files' }).waitFor()
  return path
}

async function drawIssue(page, tool, distance = { highlight: .22, box: .44, ink: .57, pin: .73 }[tool],
  issue = 'Synthetic ' + tool + ' mark') {
  await page.getByLabel('Mark tool').selectOption(tool)
  const layer = page.locator('.proof-mark-layer')
  await layer.scrollIntoViewIfNeeded()
  const { x, y, width, height } = await layer.boundingBox()
  const viewport = page.viewportSize()
  const start = Math.max(15, y + height * distance)
  const end = Math.min(viewport.height - 15, start + 42)
  assert.ok(end > start)
  if (tool === 'pin') await page.mouse.click(x + width * .15, start)
  else {
    await page.mouse.move(x + width * .15, start)
    await page.mouse.down()
    await page.mouse.move(x + width * .40, end, { steps: 6 })
    await page.mouse.up()
  }
  await page.getByRole('region', { name: 'PDF comment' }).getByRole('heading', { name: 'Add comment' }).waitFor({ timeout: 5000 })
  assert.ok(await page.getByLabel('Issue or note').evaluate((input) => document.activeElement === input))
  const popup = await page.getByRole('region', { name: 'PDF comment' }).boundingBox()
  const stage = await page.locator('.proof-stage').boundingBox()
  assert.ok(popup.x >= stage.x && popup.y >= stage.y && popup.x + popup.width <= stage.x + stage.width + 1)
  assert.ok(popup.y + popup.height <= stage.y + stage.height + 1)
  await page.getByLabel('Issue or note').fill(issue)
  await page.getByRole('button', { name: 'Save issue' }).click()
  await page.getByRole('list', { name: 'Comments on this page' }).getByText(issue).waitFor()
}

async function complete(page, accept = true) {
  page.once('dialog', (dialog) => accept ? dialog.accept() : dialog.dismiss())
  await page.getByRole('button', { name: 'Complete task and delete working files' }).click()
  if (accept) await page.getByRole('heading', { name: 'Proofreading tasks' }).waitFor()
}

async function verifyAccessGates(reviewLink) {
  const task = (await db.query("select id from studio_proof.tasks where status='review'")).rows[0].id
  const invite = new URLSearchParams(new URL(reviewLink).hash.slice(1)).get('invite')
  const session = { epoch: crypto.randomUUID(), client: 'f'.repeat(64) }
  const window = 'e'.repeat(64)
  const guest = (action, data = {}) => handler(new Request(base, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, invite, window, data: { ...data, ...session } }),
  }))
  assert.equal((await guest('part_read', { kind: 'pdf', part: 0 })).status, 410)
  assert.equal((await guest('claim')).status, 200)
  assert.equal((await guest('event', { id: crypto.randomUUID(), type: 'edit', author: 'Synthetic viewer',
    page: 1, field: 'name', value: 'Denied edit', baseVersion: 0 })).status, 403)
  assert.equal((await guest('revision_pending')).status, 403)
  await db.query("update studio_proof.windows set expires=now()-interval '1 second' where digest=studio_proof.digest($1)", [window])
  assert.equal((await guest('part_read', { kind: 'workbook', part: 0 })).status, 410)
  assert.equal((await guest('claim')).status, 200)
  const invitation = (await db.query('select id from studio_proof.invites where digest=studio_proof.digest($1)', [invite])).rows[0]
  await db.query('select public.studio_proof_command($1,$2,$3,null,null,$4)', ['revoke', owner, task, invitation])
  assert.equal((await guest('part_read', { kind: 'pdf', part: 0 })).status, 403)
  assert.equal((await guest('claim')).status, 403)
  const expired = 'a'.repeat(64)
  await db.query('select public.studio_proof_command($1,$2,$3,null,null,$4)', ['invite', owner, task, { role: 'edit', secret: expired }])
  await db.query("update studio_proof.invites set expires=now()-interval '1 second' where digest=studio_proof.digest($1)", [expired])
  const claimExpired = await handler(new Request(base, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'claim', invite: expired, window, data: session }),
  }))
  assert.equal(claimExpired.status, 403)
}

try {
  let ownerSession
  if (hosted) {
    const env = loadEnv('development', process.cwd(), 'VITE_SUPABASE_')
    const url = env.VITE_SUPABASE_URL
    const key = env.VITE_SUPABASE_PUBLISHABLE_KEY
    const api = await fetch(url + '/functions/v1/proofreading', {
      method: 'OPTIONS', headers: { apikey: key, origin }, signal: AbortSignal.timeout(15000),
    })
    assert.equal(api.headers.get('access-control-allow-origin'), origin)
    supportsHostedRevisions = api.headers.get('x-studio-proof-api') === '3'
    if (deployed) assert.ok(supportsHostedRevisions, 'The deployed Studio smoke test requires proofreading API v3.')
    ownerSession = await waitForProofOwner({ url, key })
  } else {
    await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint);
    create table storage.objects (bucket_id text, name text, primary key(bucket_id,name));
    alter table storage.objects enable row level security;
    `)
    for (const migration of ['20261212000100_proofreading.sql', '20261212000200_proofreading_edits.sql',
      '20261212000300_proofreading_revisions.sql']) {
      await db.exec(await readFile('supabase/migrations/' + migration, 'utf8'))
    }
    await db.query('insert into studio_proof.owners values ($1)', [owner])
  }
  const existing = (hosted || deployed) && await fetch(base + '/?proofreading=1', { signal: AbortSignal.timeout(5000) })
    .then((response) => response.ok).catch(() => false)
  if (deployed) assert.ok(existing, 'The deployed Studio frontend is unavailable.')
  else if (!existing) {
    vite = await createServer({ server: { port: testPort, strictPort: true, host: '127.0.0.1', watch: { ignored: ['**/work/**'] } } })
    await vite.listen()
  }
  browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
  const designer = await context()
  if (hosted) await designer.addInitScript(({ session, site }) => {
    if (window === window.top && location.href.startsWith(site)) {
      sessionStorage.setItem('studio-proof-owner', JSON.stringify(session))
    }
  }, { session: ownerSession, site: base + '/' })
  const tab = await designer.newPage()
  tab.setDefaultTimeout(20000)
  await createFixture(tab)
  await tab.getByRole('button', { name: 'Share for proofreading' }).click()
  if (!hosted) {
    await tab.getByLabel('Email').fill(ownerLogin.email)
    await tab.getByLabel('Password').fill('fixture-password')
    await tab.getByRole('button', { name: 'Sign in' }).click()
  }
  await upload(tab, 'Synthetic manual review', true)
  pretty('Owner uploaded the PDF, workbook, and manifest.')
  if (!hosted) {
    await verifyAccessGates(await invite(tab, 'proofreading'))
    pretty('Unclaimed and expired windows, revoked and expired links, and read-link edit requests were blocked.')
  }
  const reviewLink = await invite(tab, 'proofreading')
  const review = await context()
  const windows = await Promise.all([review.newPage(), review.newPage(), review.newPage()])
  await Promise.all(windows.map((window) => window.goto(reviewLink)))
  await Promise.all(windows.map((window) => window.getByText(/Proofreading link|Both windows for this link are in use/).first().waitFor()))
  const admitted = []
  let blocked
  for (const window of windows) {
    if (await window.getByText('Both windows for this link are in use.', { exact: true }).count()) blocked = window
    else admitted.push(window)
  }
  assert.equal(admitted.length, 2)
  assert.ok(blocked)
  await waitForReview(admitted[0])
  const [reviewer, spare] = admitted
  await assertPageFits(reviewer)
  await spare.setViewportSize({ width: 390, height: 740 })
  await waitForReview(spare)
  await assertPageFits(spare)
  await verifyWorkbookDownload(reviewer)
  await reviewer.getByLabel('Worksheet').selectOption('1')
  await reviewer.getByText('Visible in proof', { exact: true }).waitFor()
  for (let i = 0; i < 2; i++) await reviewer.getByRole('button', { name: 'Columns →' }).click()
  await reviewer.getByText('Wide hidden column value', { exact: true }).waitFor()
  await spare.getByRole('button', { name: 'Leave review' }).click()
  await spare.getByRole('heading', { name: 'Review window closed' }).waitFor()
  await blocked.getByRole('button', { name: 'Retry' }).click()
  await waitForReview(blocked)
  await reviewer.getByRole('button', { name: 'Comments', exact: true }).click()
  await reviewer.getByLabel('Reviewer name').fill('Synthetic reviewer')
  await reviewer.getByRole('button', { name: 'Place pin at page centre' }).click()
  await reviewer.getByLabel('Issue or note').fill('An issue to recover after reload.')
  await reviewer.getByText('Draft saved on this device.').waitFor()
  await reviewer.reload()
  await waitForReview(reviewer)
  assert.equal(await reviewer.getByLabel('Issue or note').inputValue(), 'An issue to recover after reload.')
  disconnected.add(review)
  await reviewer.getByRole('button', { name: 'Save issue' }).click()
  await reviewer.waitForFunction(() => document.querySelector('textarea[placeholder="Describe what needs attention"]')?.value === '')
  await reviewer.getByText(/Sync paused|Pending work stays on this device/).waitFor()
  await reviewer.getByRole('button', { name: 'Open comment 1', exact: true }).waitFor()
  await reviewer.getByText('Pending sync', { exact: true }).waitFor()
  if (!hosted) assert.equal((await db.query("select count(*)::integer n from studio_proof.entries where data->>'type'='note'")).rows[0].n, 0)
  disconnected.delete(review)
  await reviewer.getByRole('button', { name: 'Sync now' }).click()
  try { await (await activity(reviewer)).getByText('An issue to recover after reload.').waitFor({ timeout: 12500 }) }
  catch (error) {
    console.error('Reviewer statuses:', await reviewer.locator('[role=status]').allTextContents())
    if (!hosted) console.error('Stored operation count:', (await db.query('select count(*) from studio_proof.entries')).rows[0].count)
    throw error
  }
  assert.equal(await reviewer.getByRole('button', { name: 'Save text correction' }).isVisible(), false)
  await reviewer.getByRole('button', { name: 'Send handoff' }).click()
  await reviewer.getByText('Reviewer handoff received.').waitFor()
  pretty('Two windows admitted, third blocked, slot released, and a recovered offline note synced.')
  await tab.getByRole('button', { name: 'Sync now' }).click()
  await tab.getByText('Reviewer handoff received.').waitFor()
  if (!hosted) {
    const task = (await db.query("select id from studio_proof.tasks where status='review'")).rows[0].id
    await assert.rejects(db.query(
      'select public.studio_proof_command($1,$2,$3,null,null,$4)', ['finish', owner, task, { confirmed: true }],
    ), (error) => error.code === 'PT409')
  }
  const marked = await saveCompletion(tab, 'Prepare marked PDF for manual editing', 'marked.pdf')
  assert.equal((await PDFDocument.load(await readFile(marked))).getPageCount(), pages + 1)
  const beforeCleanup = stored.size
  await complete(tab, false)
  if (hosted) {
    await complete(tab)
  } else {
    assert.equal(stored.size, beforeCleanup)
    failCleanup = true
    tab.once('dialog', (dialog) => dialog.accept())
    await tab.getByRole('button', { name: 'Complete task and delete working files' }).click()
    await tab.getByText(/Cleanup is incomplete/).waitFor()
    assert.equal(stored.size, beforeCleanup)
    await tab.getByRole('button', { name: 'Task list' }).click()
    await tab.getByRole('button', { name: 'Resume cleanup' }).click()
  }
  await tab.getByText('Completed · ' + pages + ' pages · 1 issues').first().waitFor()
  if (!hosted) {
    assert.equal(stored.size, 0)
    assert.equal((await db.query('select count(*)::integer n from studio_proof.working')).rows[0].n, 0)
    assert.equal((await db.query("select count(*)::integer n from studio_proof.tasks where status='completed' and outcome='marked'")).rows[0].n, 1)
  }
  pretty('Marked PDF saved and independently reopened. Cancel retained the files. Confirm cleaned the task.')
  await review.close()

  await upload(tab, 'Synthetic Studio correction')
  const recheckLink = await invite(tab, 'proofreading')
  const recheck = await (await context()).newPage()
  await recheck.goto(recheckLink)
  await waitForReview(recheck)
  await recheck.getByLabel('Reviewer name').fill('Synthetic rechecker')
  await recheck.getByRole('button', { name: 'Place pin at page centre' }).click()
  await recheck.getByLabel('Issue or note').fill('Please correct the name, portrait and sector.')
  await recheck.getByRole('button', { name: 'Save issue' }).click()
  await recheck.getByRole('button', { name: 'Open comment 1', exact: true }).waitFor()
  for (const tool of ['highlight','box','ink']) await drawIssue(recheck, tool)
  await drawIssue(recheck, 'pin')
  await drawIssue(recheck, 'box', .87, 'Second rectangle on the same page')
  assert.equal(await recheck.locator('.proof-markers button').count(), 6)
  await recheck.getByRole('button', { name: 'Open comment 1', exact: true }).click()
  await recheck.getByRole('region', { name: 'PDF comment' }).getByText('Please correct the name, portrait and sector.').waitFor()
  assert.ok(!(await recheck.getByRole('region', { name: 'PDF comment' }).textContent()).includes('null'))
  await recheck.screenshot({ path: resolve(resultDir, 'workspace-comment.png') })
  await recheck.getByRole('button', { name: 'Close comment' }).click()
  await recheck.getByRole('button', { name: 'Comment 3', exact: true }).click()
  await recheck.getByRole('region', { name: 'PDF comment' }).getByText('Synthetic box mark').waitFor()
  await recheck.keyboard.press('Escape')
  await recheck.getByLabel('Page fit').selectOption('width')
  await recheck.getByLabel('Page fit').selectOption('page')
  await assertPageFits(recheck)
  await recheck.getByRole('button', { name: 'Next', exact: true }).click()
  await recheck.getByLabel('Placement page 2').waitFor()
  assert.equal(await recheck.locator('.proof-markers button').count(), 0)
  await recheck.getByRole('button', { name: 'Previous', exact: true }).click()
  await recheck.getByLabel('Placement page 1').waitFor()
  assert.equal(await recheck.locator('.proof-markers button').count(), 6)
  pretty('Six comments on one page, including repeat pins and rectangles, opened independently from their markers or the list.')
  const editLink = await invite(tab, 'editing')
  const editContext = await context()
  const editor = await editContext.newPage()
  await editor.goto(editLink)
  await waitForReview(editor)
  await editor.getByLabel('Reviewer name').fill('Synthetic editor')
  await verifyWorkbookDownload(editor)
  pretty('Both guest links downloaded the exact original workbook.')
  await editor.getByRole('button', { name: 'Corrections', exact: true }).click()
  await editor.getByLabel('Text field').selectOption('name')
  await editor.getByLabel('Corrected value').fill('Avery Reviewed')
  if (!fullSize && !hosted) disconnected.add(editContext)
  await editor.getByRole('button', { name: 'Save text correction' }).click()
  if (!fullSize && !hosted) {
    await editor.waitForFunction(() => document.querySelector('input[placeholder="Corrected value"]')?.value === '')
    await editor.getByText(/Sync paused|Pending work stays on this device/).waitFor()
    await tab.getByRole('button', { name: 'Sync now' }).click()
    await (await activity(tab)).getByText('Synthetic ink mark').waitFor()
    await tab.getByRole('button', { name: 'Corrections', exact: true }).click()
    await tab.getByLabel('Text field').selectOption('name')
    await tab.getByLabel('Corrected value').fill('Avery Interim')
    await tab.getByRole('button', { name: 'Save text correction' }).click()
    await (await activity(tab)).getByText('Name → Avery Interim').waitFor()
    disconnected.delete(editContext)
    await editor.reload()
    await waitForReview(editor)
    await editor.getByText('Page 1 · Name · Current Avery Interim · Pending Avery Reviewed', { exact: true }).waitFor()
    editor.once('dialog', (dialog) => dialog.accept())
    await editor.getByRole('button', { name: 'Apply pending correction' }).click()
  }
  await (await activity(editor)).getByText('Name → Avery Reviewed').waitFor()
  await editor.getByLabel('Text field').selectOption('sector')
  await editor.getByLabel('Corrected value').fill('Green Energy')
  await editor.getByLabel('Apply to PDF pages').fill('0')
  await editor.getByRole('button', { name: 'Save text correction' }).click()
  await editor.getByText('Enter page numbers or ranges inside this PDF.', { exact: true }).waitFor()
  await editor.getByLabel('Apply to PDF pages').fill('1-2')
  editor.once('dialog', (dialog) => dialog.accept())
  await editor.getByRole('button', { name: 'Save text correction' }).click()
  await (await activity(editor)).getByText('2 pages changed').waitFor({ timeout: hosted || fullSize ? 180000 : 30000 })
  await editor.getByText('Replace or adjust an image', { exact: true }).click()
  await editor.getByLabel('Replacement file').setInputFiles(resolve(fixtures, 'Replacement.png'))
  await editor.getByRole('button', { name: 'Preview replacement' }).click()
  try { await editor.getByText('Check the image before saving the replacement.').waitFor({ timeout: hosted || fullSize ? 120000 : 20000 }) }
  catch (error) {
    console.error('Replacement preview statuses:', await editor.locator('[role=status]').allTextContents())
    throw error
  }
  await editor.getByRole('button', { name: 'Use reviewed replacement' }).click()
  await editor.getByText('1 page changed').waitFor()
  await editor.getByLabel('Zoom (0.5–2)').fill('0.75')
  await editor.getByRole('button', { name: 'Save frame adjustment' }).click()
  await editor.locator('.proof-timeline').getByText('1 page changed').nth(1).waitFor()
  if (!fullSize) {
    await editor.getByLabel('Image on this page').selectOption('logo')
    await editor.getByLabel('Replacement file').setInputFiles(resolve(fixtures, 'Replacement.png'))
    await editor.getByRole('button', { name: 'Preview replacement' }).click()
    await editor.getByText('Check the image before saving the replacement.').waitFor()
    await editor.getByRole('button', { name: 'Use reviewed replacement' }).click()
    await editor.locator('.proof-timeline').getByText('1 page changed').nth(2).waitFor()
  }
  await editor.getByRole('button', { name: 'Send handoff' }).click()
  await editor.getByText('Reviewer handoff received.').waitFor()
  await tab.getByRole('button', { name: 'Sync now' }).click()
  await tab.getByText('Reviewer handoff received.').waitFor()
  await (await activity(tab)).getByText('Please correct the name, portrait and sector.').waitFor()
  await tab.getByRole('button', { name: 'Corrections', exact: true }).click()
  await tab.getByLabel('Text field').selectOption('role')
  await tab.getByLabel('Corrected value').fill('Senior Analyst')
  await tab.getByRole('button', { name: 'Save text correction' }).click()
  await (await activity(tab)).getByText('Profile → Senior Analyst').waitFor()
  if (supportsHostedRevisions) {
    failRevisionUpload = true
    revisionChunksBeforeFailure = 1
    const publish = tab.getByRole('button', { name: 'Publish corrected proof' })
    await tab.getByRole('button', { name: 'Share task', exact: true }).click()
    await publish.click()
    await tab.getByText('Failed to fetch', { exact: true }).waitFor({ timeout: 60000 })
    if (!hosted) assert.equal((await db.query('select count(*)::integer n from studio_proof.revisions where number is not null')).rows[0].n, 0)
    await tab.reload()
    await tab.getByRole('button', { name: 'Open task' }).click()
    await waitForReview(tab)
    await tab.getByRole('button', { name: 'Share task', exact: true }).click()
    await publish.click()
    await tab.getByText('Proof 2 published on the existing review links.').waitFor({ timeout: 120000 })
    await recheck.getByRole('button', { name: 'Sync now' }).click()
    await recheck.getByText('Published proof 2', { exact: true }).waitFor()
    await recheck.reload()
    await recheck.getByText('Published proof 2', { exact: true }).waitFor()
    await recheck.getByLabel('Placement page 1').waitFor()
    await recheck.getByText('Waiting for a reviewer handoff.', { exact: true }).waitFor()
    await recheck.getByRole('button', { name: 'View original proof' }).click()
    await recheck.getByText('Published proof 1 · Newer proof 2 available', { exact: true }).waitFor()
    await recheck.getByLabel('Placement page 1').waitFor()
    await recheck.getByLabel('Reviewer name').fill('Synthetic rechecker')
    await recheck.getByRole('button', { name: 'Send handoff' }).click()
    await recheck.getByText('Open the latest proof before sending a handoff.', { exact: true }).waitFor()
    await recheck.getByRole('button', { name: 'View latest proof' }).click()
    await recheck.getByText('Published proof 2', { exact: true }).waitFor()
    await recheck.getByLabel('Placement page 1').waitFor()
    await editor.getByRole('button', { name: 'Sync now' }).click()
    await editor.getByText('Published proof 2', { exact: true }).waitFor()
    await editor.getByLabel('Placement page 1').waitFor()
    if (!hosted) {
      const published = (await db.query('select id, task, pdf from studio_proof.revisions where number=2')).rows[0]
      const publishedPdf = Buffer.concat([...stored.entries()]
        .filter(([key]) => key.startsWith(published.task + '/revisions/' + published.id + '/pdf/'))
        .sort(([left], [right]) => Number(left.split('/').at(-1)) - Number(right.split('/').at(-1)))
        .map(([, bytes]) => Buffer.from(bytes)))
      assert.equal(await sha256(publishedPdf), published.pdf.digest)
      assert.equal((await PDFDocument.load(publishedPdf)).getPageCount(), pages)
      await writeFile(resolve(resultDir, 'published.pdf'), publishedPdf)
    }
    await recheck.getByLabel('Reviewer name').fill('Synthetic rechecker')
    await recheck.getByRole('button', { name: 'Send handoff' }).click()
    await recheck.getByText('Reviewer handoff received.').waitFor()
    await tab.getByRole('button', { name: 'Sync now' }).click()
    await tab.getByText('Reviewer handoff received.').waitFor()
    pretty('A failed revision upload left proof 1 active. Retry published proof 2 on the original links and the revised PDF checksum matched.')
  } else {
    pretty('Hosted API v2 supports corrected downloads. Republishing on the existing link requires the v3 pilot migration and function.')
  }
  const clean = await saveCompletion(tab, 'Prepare final Studio PDF', 'clean.pdf')
  assert.equal((await PDFDocument.load(await readFile(clean))).getPageCount(), pages)
  const manifestDownload = tab.waitForEvent('download')
  await tab.getByRole('button', { name: 'Save updated manifest' }).click()
  await (await manifestDownload).saveAs(resolve(resultDir, 'clean.json'))
  const manifest = JSON.parse(await readFile(resolve(resultDir, 'clean.json'), 'utf8'))
  assert.equal(manifest.pages[0].studentName, 'Avery Reviewed')
  assert.equal(manifest.pages[0].renderedFields.role, 'SENIOR ANALYST')
  assert.equal(manifest.pages[0].portrait, 'Proofreading replacement')
  assert.equal(manifest.pages[0].proofreadImageLayout.portrait.zoom, .75)
  assert.deepEqual(manifest.pages.slice(0, 2).map((entry) => entry.renderedFields.sector), ['GREEN ENERGY','GREEN ENERGY'])
  assert.ok(manifest.pages.slice(2).every((entry) => entry.renderedFields.sector === 'SOFTWARE'))
  await complete(tab)
  if (!hosted) {
    assert.equal(stored.size, 0)
    assert.equal((await db.query("select count(*)::integer n from studio_proof.tasks where status='completed'")).rows[0].n, 2)
  }
  await editor.getByRole('heading', { name: 'Review link closed' }).waitFor({ timeout: 20000 })
  assert.equal(visibleError, undefined)
  await writeFile(resolve(resultDir, 'success.txt'), 'Both completion paths passed.')
  pretty('Studio text, batch, portrait, and framing edits saved in a new PDF and manifest. Cleanup retained only task history.')
  pretty('Synthetic test artifacts: ' + resultDir)
} finally {
  await browser?.close()
  await vite?.close()
  await db?.close()
}
