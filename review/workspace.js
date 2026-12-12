import './workspace.css'
import {
  clearOwnerSession, configured, getPart, openGuest, ownerSession, partSize, proofCall,
  proofFile, proofUrl, randomSecret, signIn, uploadPart, uploadProofAsset,
} from './client.js'
import { acknowledge, journalEntry, pendingEntries, readDraft, rebaseQueuedEntry, saveDraft } from './journal.js'
import { proofChanges, selectedPages } from './changes.js'
import { renderPlacementPreview, renderRangedPlacementPreview } from '../cutout-preview.js'
import { sha256 } from '../sha256.js'

function node(tag, attrs = {}, ...children) {
  const element = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') element.className = value
    else if (key.startsWith('on')) element.addEventListener(key.slice(2), value)
    else if (value === true) element.setAttribute(key, '')
    else if (value !== false && value != null) element.setAttribute(key, value)
  }
  element.append(...children.filter((child) => child != null))
  return element
}

const button = (label, onClick, style = 'secondary') => node('button', { class: style, type: 'button', onclick: onClick }, label)
const field = (label, input) => node('label', {}, label, input)
const status = () => node('p', { role: 'status' })
const card = (title, ...content) => node('section', { class: 'card proof-card' }, node('h2', {}, title), ...content)
const option = (value, title) => node('option', { value }, title)
const report = (line, text) => { line.textContent = text }

function documentWorker() {
  const worker = new Worker(new URL('./document-worker.js', import.meta.url), { type: 'module' })
  let sequence = 0
  const pending = new Map()
  worker.onmessage = ({ data }) => {
    const waiter = pending.get(data.id)
    if (!waiter) return
    pending.delete(data.id)
    if (data.error) waiter.reject(new Error(data.error))
    else waiter.resolve(data.value)
  }
  worker.onerror = () => {
    for (const waiter of pending.values()) waiter.reject(new Error('The document worker stopped. Reopen the task.'))
    pending.clear()
  }
  return (action, args) => new Promise((resolve, reject) => {
    const id = ++sequence
    pending.set(id, { resolve, reject })
    worker.postMessage({ id, action, args })
  })
}

function ownerSignIn(main, source) {
  const email = node('input', { type: 'email', autocomplete: 'username', required: true })
  const password = node('input', { type: 'password', autocomplete: 'current-password', required: true })
  const form = node('form', {}, node('div', { class: 'row' }, field('Email', email), field('Password', password)))
  const submit = node('button', { type: 'submit' }, 'Sign in')
  const line = status()
  form.append(submit, line)
  form.onsubmit = async (event) => {
    event.preventDefault()
    submit.disabled = true
    try {
      await signIn(email.value.trim(), password.value)
      password.value = ''
      await taskList(main, source)
    } catch (error) { report(line, error.message) }
    finally { submit.disabled = false }
  }
  main.replaceChildren(card('Proofreading owner sign-in', form))
}

async function describeFiles(source, run) {
  const caps = { pdf: 128 * partSize, workbook: 12 * partSize, manifest: 4 * partSize }
  const descriptors = {}
  for (const [kind, max] of Object.entries(caps)) {
    const file = source[kind]
    if (!file?.size || file.size > max) throw new Error('Choose a ' + kind + ' file under the pilot size limit.')
    descriptors[kind] = { size: file.size, digest: await sha256(await file.arrayBuffer()) }
  }
  const manifest = JSON.parse(await source.manifest.text())
  if (descriptors.workbook.digest !== manifest.workbookSha256) throw new Error('The workbook does not match the manifest.')
  const pages = await run('page_count', { pdf: await source.pdf.arrayBuffer() })
  if (pages > 500 || pages !== manifest.pages?.length
    || manifest.pages.some((page, index) => page.page !== index + 1 || !page.sheet || !Number.isInteger(page.row))) {
    throw new Error('The page manifest does not match this PDF or the PDF exceeds 500 pages.')
  }
  if (manifest.pdfSha256 && manifest.pdfSha256 !== descriptors.pdf.digest) throw new Error('The PDF does not match the manifest checksum.')
  const sheets = await run('workbook', { bytes: new Uint8Array(await source.workbook.arrayBuffer()) })
  if (manifest.pages.some((page) => !sheets.some((sheet) => sheet.name === page.sheet && sheet.rows >= page.row))) {
    throw new Error('A manifest row does not exist in the original workbook.')
  }
  return { files: descriptors, pages, sheets }
}

async function taskList(main, source) {
  const context = { owner: true }
  const line = status()
  const list = node('ul', { class: 'photo-match-list' })
  const title = node('input', { maxlength: 80, placeholder: 'December placement review', required: true })
  const inputFiles = Object.fromEntries([
    ['pdf', '.pdf'], ['workbook', '.xlsx,.xls,.csv'], ['manifest', '.json'],
  ].map(([kind, accept]) => [kind, node('input', { type: 'file', accept, required: !source })]))
  const tabs = node('p', { class: 'proof-share-sheets' })
  const form = node('form', {},
    field('Task label', title),
    source ? node('p', {}, 'Sharing the current Studio export, its manifest, and the original workbook.')
      : node('div', { class: 'row' }, field('Studio PDF', inputFiles.pdf), field('Original Excel', inputFiles.workbook),
        field('Page manifest', inputFiles.manifest)),
    tabs,
  )
  let active
  let checked
  let busy = false
  const upload = node('button', { type: 'submit' }, 'Check files')
  form.append(upload)
  main.replaceChildren(card('Proofreading tasks',
    node('div', { class: 'actions' }, node('a', { class: 'button secondary', href: import.meta.env.BASE_URL }, 'Back to Studio'),
      button('Sign out', () => { clearOwnerSession(); ownerSignIn(main, source) })),
    list, line), card('Share a Studio proof', form))

  try {
    const tasks = await proofCall(context, 'tasks')
    active = tasks.find((task) => task.status !== 'completed')
    for (const task of tasks) {
      const label = { uploading: 'Upload in progress', review: 'In review', cleaning: 'Cleaning up', completed: 'Completed' }[task.status]
      const item = node('li', {}, node('strong', {}, task.label), node('p', {}, label + ' · ' + task.pages + ' pages · ' + task.issue_count + ' issues'))
      const taskContext = { ...context, task: task.id }
      if (task.status === 'review') item.append(button('Open task', () => openReview(main, taskContext)))
      if (task.status === 'cleaning') item.append(button('Resume cleanup', async () => {
        try {
          await proofCall(taskContext, 'finish')
          await taskList(main, source)
        } catch (error) { report(line, error.message) }
      }))
      list.append(item)
    }
    if (!tasks.length) list.append(node('li', {}, 'No proofreading tasks yet.'))
    if (active?.status === 'uploading') {
      title.value = active.label
      report(line, 'Choose the same files to resume the unfinished upload.')
    } else if (active) {
      form.hidden = true
      report(line, 'The Free pilot supports one active proof at a time.')
    }
  } catch (error) {
    if (error.status === 401) { clearOwnerSession(); ownerSignIn(main, source); return }
    report(line, error.message)
    form.hidden = true
  }

  const reset = () => {
    checked = undefined
    upload.textContent = 'Check files'
    report(tabs, '')
  }
  for (const input of [title, ...Object.values(inputFiles)]) input.addEventListener('change', reset)
  form.onsubmit = async (event) => {
    event.preventDefault()
    if (busy) return
    busy = true
    upload.disabled = true
    for (const input of [title, ...Object.values(inputFiles)]) input.disabled = true
    try {
      const files = source || Object.fromEntries(Object.entries(inputFiles).map(([kind, input]) => [kind, input.files[0]]))
      if (!checked) {
        report(line, 'Checking PDF and exact workbook…')
        checked = await describeFiles(files, documentWorker())
        report(tabs, 'Both links show every workbook sheet and column. Sheets: ' +
          checked.sheets.map(({ name, hidden }) => name + (hidden ? ' (hidden in Excel)' : '')).join(', ') + '.')
        upload.textContent = 'Upload and open proof'
        report(line, 'Files passed the share checks.')
        return
      }
      context.task = active?.id || context.task || crypto.randomUUID()
      await proofCall(context, 'create', { label: title.value, files: checked.files, pages: checked.pages })
      const total = Object.values(files).reduce((sum, file) => sum + Math.ceil(file.size / partSize), 0)
      let done = 0
      for (const [kind, file] of Object.entries(files)) {
        for (let offset = 0; offset < file.size; offset += partSize) {
          report(line, 'Uploading file part ' + (done + 1) + ' of ' + total + '…')
          await uploadPart(context, kind, offset / partSize, file.slice(offset, offset + partSize))
          done++
        }
      }
      await proofCall(context, 'publish')
      await openReview(main, { ...context }, files)
    } catch (error) { report(line, error.message) }
    finally {
      for (const input of [title, ...Object.values(inputFiles)]) input.disabled = false
      busy = false
      upload.disabled = false
    }
  }
}

function pdfRanges(context, kind = 'pdf') {
  const cache = new Map()
  return async (begin, end) => {
    const bytes = new Uint8Array(end - begin)
    for (let index = Math.floor(begin / partSize); index <= Math.floor((end - 1) / partSize); index++) {
      if (!cache.has(index)) {
        cache.set(index, getPart(context, kind, index).catch((error) => { cache.delete(index); throw error }))
        if (cache.size > 10) cache.delete(cache.keys().next().value)
      }
      const part = await cache.get(index)
      const origin = index * partSize
      const start = Math.max(begin, origin)
      const sub = part.subarray(start - origin, Math.min(end, origin + part.length) - origin)
      bytes.set(sub, start - begin)
    }
    return bytes
  }
}

function workbookPane(run, sheets, getPage) {
  let active = 0
  let row = 0
  let column = 0
  let sequence = 0
  const select = node('select', {}, ...sheets.map(({ name, hidden }, index) => option(index, name + (hidden ? ' (hidden in Excel)' : ''))))
  const table = node('div', { class: 'proof-grid-frame' })
  const position = status()
  const update = async () => {
    const id = ++sequence
    const result = await run('cells', { sheet: active, row, column })
    if (id !== sequence) return
    const { rows, columns } = result
    const head = node('thead', {}, node('tr', {}, node('th', { scope: 'col' }, 'Row'),
      ...columns.map((name) => node('th', { scope: 'col' }, name))))
    const body = node('tbody', {}, ...rows.map((cells, index) =>
      node('tr', {}, node('th', { scope: 'row' }, String(row + index + 1)),
        ...cells.map((cell) => node('td', { title: cell?.formula ? '=' + cell.formula : cell?.value }, String(cell?.value ?? ''))))))
    table.replaceChildren(node('table', {}, head, body))
    report(position, rows.length ? 'Rows ' + (row + 1) + '–' + (row + rows.length) + ' of ' + sheets[active].rows : 'This sheet is empty.')
  }
  const runUpdate = () => { void update().catch((error) => report(position, error.message)) }
  select.onchange = () => { active = Number(select.value); row = column = 0; runUpdate() }
  const jump = (entry = getPage()) => {
    const index = sheets.findIndex((sheet) => sheet.name === entry?.sheet)
    if (index < 0) return
    active = index
    row = Math.max(0, entry.row - 1)
    column = 0
    select.value = String(index)
    runUpdate()
  }
  const controls = node('div', { class: 'actions proof-grid-controls' },
    button('Source row for this page', () => jump()),
    button('Rows ↑', () => { row = Math.max(row - 35, 0); runUpdate() }),
    button('Rows ↓', () => { row = Math.min(row + 35, Math.max(0, sheets[active].rows - 1)); runUpdate() }),
    button('Columns ←', () => { column = Math.max(column - 12, 0); runUpdate() }),
    button('Columns →', () => { column = Math.min(column + 12, Math.max(0, sheets[active].columns - 1)); runUpdate() }))
  return { view: card('Original workbook', field('Worksheet', select), controls, position, table), jump }
}

function markLayer(canvas, items) {
  if (!canvas.width || !canvas.height) return
  const ctx = canvas.getContext('2d')
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  for (const { mark, points } of items) {
    if (!points.length) continue
    const scaled = points.map(([x, y]) => [x * canvas.width, y * canvas.height])
    const [x, y] = scaled[0]
    const [endX, endY] = scaled.at(-1)
    ctx.lineWidth = 2
    ctx.strokeStyle = '#b83e24'
    ctx.fillStyle = '#b83e24'
    if (mark === 'ink') {
      ctx.beginPath()
      ctx.moveTo(x, y)
      for (const [px, py] of scaled.slice(1)) ctx.lineTo(px, py)
      ctx.stroke()
    } else if (mark === 'box') ctx.strokeRect(x, y, endX - x, endY - y)
    else if (mark === 'highlight') {
      ctx.fillStyle = '#ffca4a68'
      ctx.fillRect(x, y, endX - x, endY - y)
    }
    ctx.fillStyle = '#a93623'
    ctx.beginPath()
    ctx.arc(x, y, 5, 0, Math.PI * 2)
    ctx.fill()
  }
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob)
  const link = node('a', { href: url, download: name })
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

const textFields = {
  name: 'Name', role: 'Profile', sector: 'Sector', package: 'Package', course: 'Course',
  specialization: 'Specialization', city: 'Native city', state: 'Native state', college: 'Graduation college',
}
let stopView = () => {}

async function openReview(main, context, localFiles, claimed) {
  stopView()
  const run = documentWorker()
  const line = status()
  report(line, 'Opening the shared proof…')
  main.replaceChildren(card('Proofreading workspace', line))
  try {
    const snapshot = claimed || await proofCall(context, 'snapshot')
    context.task = snapshot.task.id
    const { task, files, role } = snapshot
    const current = { cursor: 0, version: snapshot.version, entries: [], page: 1 }
    const scope = context.owner ? 'owner:' + ownerSession().user.id + ':' + task.id : 'guest:' + context.inviteKey + ':' + task.id
    const draftScope = scope + ':' + (context.window || 'owner')
    const local = localFiles || {}
    const getFile = (kind) => {
      local[kind] ??= proofFile(context, kind, files[kind]).catch((error) => {
        delete local[kind]
        throw error
      })
      return local[kind]
    }
    const manifest = JSON.parse(await (await getFile('manifest')).text())
    const sheets = await run('workbook', { bytes: new Uint8Array(await (await getFile('workbook')).arrayBuffer()) })
    const layer = node('canvas', { class: 'proof-mark-layer', 'aria-hidden': 'true' })
    const baseView = node('div', { class: 'proof-base-page' })
    const preview = node('div', { class: 'proof-page', 'aria-label': 'Placement PDF page' }, baseView, layer)
    const pageInput = node('input', { type: 'number', min: 1, max: task.pages, value: 1, 'aria-label': 'PDF page', inputmode: 'numeric' })
    const pageStatus = status()
    const supportsRevisions = Boolean(snapshot.revisions)
    const originalProof = { id: null, number: 1, pdf: files.pdf }
    let published = supportsRevisions ? { ...originalProof, ...await proofCall(context, 'revision_current') } : originalProof
    let viewed = published
    const revisionKind = (proof) => proof.id ? 'revisions/' + proof.id + '/pdf' : 'pdf'
    let reader = pdfRanges(context, revisionKind(viewed))
    const revisionLine = status()
    const publishLine = status()
    const pane = workbookPane(run, sheets, () => manifest.pages[current.page - 1])
    const author = node('input', { maxlength: 50, placeholder: 'Reviewer name', value: context.owner ? 'Owner' : '' })
    const message = node('textarea', { rows: 3, maxlength: 2000, placeholder: 'Describe what needs attention' })
    const tool = node('select', {}, option('pin','Pin'), option('highlight','Highlight'), option('box','Rectangle'), option('ink','Freehand'))
    const selectedField = node('select', {}, ...Object.entries(textFields).map(([key, title]) => option(key, title)))
    const editValue = node('input', { maxlength: 240, placeholder: 'Corrected value' })
    const batchPages = node('input', { maxlength: 1500, placeholder: 'Current page, or enter 2, 5–9' })
    const timeline = node('ol', { class: 'proof-timeline' })
    const saveLine = status()
    const conflictControls = node('div', {})
    const draftLine = status()
    const handoff = status()
    const receipt = node('div', { class: 'proof-receipt' })
    const canEdit = role === 'edit' || role === 'owner'
    const extendedEditor = canEdit && snapshot.editing >= 2
    const imageSlot = node('select', {}, option('portrait', 'Student portrait'), option('logo', 'Company logo'))
    const requestedImage = node('input', { type: 'file', accept: '.png,.jpg,.jpeg,.jfif,.webp' })
    const fitMode = node('select', {}, option('fit', 'Fit inside frame'), option('fill', 'Fill frame'))
    const zoom = node('input', { type: 'number', min: .5, max: 2, step: .05, value: 1 })
    const panX = node('input', { type: 'number', min: -1, max: 1, step: .1, value: 0 })
    const panY = node('input', { type: 'number', min: -1, max: 1, step: .1, value: 0 })
    const imageLine = status()
    const assetCache = new Map()
    let replacementDraft
    let replacementPreviewed = false
    let lastMark = []
    let drawing = false
    let previewController
    let stopped = false
    let syncInFlight
    let draftAt = 0
    let draftTimer
    let draftVersion = 0
    let currentReceipt
    let publishAttempt
    let publishing = false
    let heartbeat

    function paint() {
      const marked = current.entries.map((entry) => entry.data)
        .filter((item) => item.type === 'note' && item.page === current.page && (item.revision ?? null) === viewed.id)
      markLayer(layer, [...marked, { mark: tool.value, points: lastMark }])
    }

    async function showPage(number, candidate) {
      if (!Number.isInteger(number) || number < 1 || number > task.pages) return
      current.page = number
      pageInput.value = String(number)
      previewController?.abort()
      const controller = new AbortController()
      previewController = controller
      baseView.replaceChildren()
      layer.hidden = true
      report(pageStatus, 'Opening page ' + number + ' of ' + task.pages + '…')
      try {
        const canvas = candidate
          ? await renderPlacementPreview(candidate, number, controller.signal)
          : await renderRangedPlacementPreview(viewed.pdf.size, reader, number, controller.signal)
        if (controller.signal.aborted) return
        canvas.setAttribute('aria-label', 'Placement page ' + number)
        baseView.replaceChildren(canvas)
        layer.width = canvas.width
        layer.height = canvas.height
        layer.hidden = false
        paint()
        const entry = manifest.pages[number - 1]
        report(pageStatus, (candidate ? 'Corrected preview · ' : '') + 'Page ' + number + ' of ' + task.pages +
          ' · ' + entry.sheet + ', row ' + entry.row)
        return true
      } catch (error) {
        if (!controller.signal.aborted) report(pageStatus, error.message)
      }
    }

    function showRevisionState() {
      report(revisionLine, 'Published proof ' + viewed.number + (viewed.id !== published.id
        ? ' · Newer proof ' + published.number + ' available' : ''))
    }

    async function switchProof(proof) {
      if (hasOpenDraft()) {
        report(pageStatus, 'Save or clear this page draft before switching proof versions.')
        return
      }
      viewed = proof
      reader = pdfRanges(context, revisionKind(proof))
      showRevisionState()
      updateTimeline()
      await showPage(current.page)
    }

    async function refreshPublished() {
      if (!supportsRevisions || stopped) return
      const next = { ...originalProof, ...await proofCall(context, 'revision_current') }
      if (stopped || next.number <= published.number) return
      published = next
      if (!hasOpenDraft()) await switchProof(next)
      else showRevisionState()
    }

    function receivedHandoff() {
      const lastRelease = current.entries.findLast(({ data }) => data.type === 'revision')?.version ?? 0
      return current.entries.some(({ data, version }) => data.type === 'handoff' && version > lastRelease)
    }

    function updateTimeline() {
      const itemNodes = current.entries.slice(-150).reverse().map(({ data }) => {
        if (data.type === 'handoff') return node('li', {}, node('strong', {}, data.author), ' sent a handoff')
        if (data.type === 'revision') return node('li', {}, 'Owner published proof ' + data.number + ' for review')
        if (data.type === 'patch') {
          const pages = [...new Set(data.changes.map((change) => change.page))]
          const description = data.changes.map(({ page, target, value }) =>
            'Page ' + page + ' · ' + (textFields[target] ?? target) +
            (typeof value === 'string' ? ' → ' + value : value === null ? ' reset' : ' updated'))
          return node('li', {}, node('strong', {}, data.author + ' · ' + pages.length + (pages.length === 1 ? ' page changed' : ' pages changed')),
            node('details', {}, node('summary', {}, 'Show changes'),
              ...description.map((text, index) => node('p', {}, button('Page ' + data.changes[index].page,
                () => navigate(data.changes[index].page)), ' ' + text))))
        }
        const summary = data.type === 'edit' ? textFields[data.field] + ' → ' + data.value : data.message
        const olderNote = data.type === 'note' && (data.revision ?? null) !== viewed.id
        return node('li', {},
          button('Page ' + data.page, () => navigate(data.page)), node('strong', {}, ' ' + data.author),
          olderNote ? ' · Earlier proof' : null,
          node('p', {}, summary))
      })
      timeline.replaceChildren(...itemNodes)
      report(handoff, receivedHandoff() ? 'Reviewer handoff received.' : 'Waiting for a reviewer handoff.')
      paint()
    }

    async function updateEntries() {
      let batch = await proofCall(context, 'entries', { after: current.cursor })
      let changed = false
      while (!stopped && batch.length) {
        // Multiple refreshes can resolve out of order.
        batch = batch.filter(({ version }) => version > current.cursor)
        if (!batch.length) break
        current.entries.push(...batch)
        current.cursor = batch.at(-1).version
        current.version = Math.max(current.version, current.cursor)
        changed = true
        if (batch.length < 150) break
        batch = await proofCall(context, 'entries', { after: current.cursor })
      }
      if (changed && !stopped) updateTimeline()
    }

    function showEditConflict(entry) {
      const comparedVersion = current.version
      const { data } = entry
      const pending = data.changes ?? [{ page: data.page, target: data.field, value: data.value }]
      const latest = new Map(proofChanges(current.entries).map(({ page, target, value }) => [page + ':' + target, value]))
      const describe = (value) => typeof value === 'string' ? value : value?.fit
        ? value.fit + ' at ' + Math.round(value.zoom * 100) + '% (' + value.x + ', ' + value.y + ')'
        : value?.id ? 'Replacement image' : 'Source value'
      const targets = { portrait: 'Student portrait', logo: 'Company logo',
        portraitLayout: 'Portrait framing', logoLayout: 'Logo framing' }
      const retry = button('Apply pending correction', async () => {
        if (!window.confirm('Apply this correction to the current proof?')) return
        try {
          await rebaseQueuedEntry(entry.id, comparedVersion)
          conflictControls.replaceChildren()
          await sync()
        } catch (error) { report(saveLine, error.message) }
      })
      const discard = button('Discard pending correction', async () => {
        if (!window.confirm('Discard this unsynced correction?')) return
        try {
          await acknowledge(entry.id)
          conflictControls.replaceChildren()
          await sync()
        } catch (error) { report(saveLine, error.message) }
      })
      conflictControls.replaceChildren(node('p', {}, 'Compare this pending correction with the latest saved values.'),
        node('ul', {}, ...pending.map(({ page, target, value }) => node('li', {},
          'Page ' + page + ' · ' + (textFields[target] ?? targets[target]) + ' · Current ' +
          describe(latest.get(page + ':' + target)) + ' · Pending ' + describe(value)))),
        node('div', { class: 'actions' }, retry, discard))
    }

    function sync() {
      if (stopped || syncInFlight) return syncInFlight
      syncInFlight = (async () => {
        const items = await pendingEntries(scope)
        if (items.length) report(saveLine, 'Saved on this device. Syncing ' + items.length + ' change(s)…')
        for (const entry of items) {
          if (stopped) return
          if (entry.upload) await uploadProofAsset(context, entry.upload)
          let saved
          try {
            saved = await proofCall(context, entry.action, entry.data)
          } catch (error) {
            if (error.status === 409 && /proof (?:has )?changed/i.test(error.message) &&
              (entry.data.type === 'edit' || entry.data.type === 'patch')) {
              await updateEntries()
              if (!stopped) showEditConflict(entry)
            }
            throw error
          }
          current.version = Math.max(current.version, saved.version || 0)
          await acknowledge(entry.id)
        }
        if (!stopped) {
          await updateEntries()
          conflictControls.replaceChildren()
          report(saveLine, 'Submitted changes synced.')
        }
      })().catch((error) => {
        if (!stopped) report(saveLine, 'Sync paused. Checked changes remain on this device. ' + error.message)
        throw error
      }).finally(() => { syncInFlight = undefined })
      return syncInFlight
    }

    const draft = () => ({ author: author.value, message: message.value, tool: tool.value, field: selectedField.value,
      value: editValue.value, points: lastMark, page: current.page, batch: batchPages.value,
      replacement: replacementDraft, slot: imageSlot.value, layout: [fitMode.value, zoom.value, panX.value, panY.value],
      proof: viewed })
    const hasOpenDraft = () => Boolean(message.value.trim() || editValue.value.trim() || lastMark.length || replacementDraft)
    async function checkpoint() {
      const version = ++draftVersion
      const next = draft()
      if (!stopped) report(draftLine, 'Saving draft on this device…')
      try {
        await saveDraft(draftScope, next)
        if (!stopped && version === draftVersion) {
          report(draftLine, next.message || next.value || next.points.length || next.replacement ? 'Draft saved on this device.' : '')
        }
      } catch {
        if (!stopped) report(draftLine, 'Local autosave is unavailable. Keep this tab open and try submitting again.')
      }
    }
    function scheduleDraft() {
      draftVersion++
      report(draftLine, 'Saving draft on this device…')
      if (draftTimer) return
      draftTimer = setTimeout(() => {
        draftTimer = undefined
        if (!stopped) void checkpoint()
      }, 450)
    }
    function navigate(number) {
      if (!Number.isInteger(number) || number < 1 || number > task.pages || number === current.page) return
      if (hasOpenDraft()) {
        pageInput.value = String(current.page)
        report(pageStatus, 'Save or clear the current page draft before changing pages.')
        return
      }
      void showPage(number)
      pane.jump(manifest.pages[number - 1])
    }
    const attemptSync = () => { void sync()?.catch(() => {}) }
    async function enqueue(action, values, afterPersist, upload) {
      if (!author.value.trim()) { author.focus(); throw new Error('Enter a reviewer name.'); }
      const data = { id: crypto.randomUUID(), author: author.value.trim(), ...values }
      await journalEntry(scope, action, data, afterPersist ? draftScope : undefined, upload)
      afterPersist?.()
      await checkpoint()
      report(saveLine, 'Change saved on this device.')
      await sync()?.catch(() => {})
    }

    const noteForm = node('form', {}, field('Reviewer name', author), field('Mark tool', tool),
      field('Issue or note', message),
      node('div', { class: 'actions' }, button('Place pin at page centre', () => {
        if (!baseView.firstChild) { report(saveLine, 'Wait for the PDF page to open before marking it.'); return }
        tool.value = 'pin'
        lastMark = [[.5, .5]]
        paint()
        void checkpoint()
      }), node('button', { type: 'submit' }, 'Save issue'),
      button('Clear draft', () => { message.value = editValue.value = ''; lastMark = []; paint(); void checkpoint() })))
    noteForm.onsubmit = async (event) => {
      event.preventDefault()
      const text = message.value.trim()
      if (!text) { report(saveLine, 'Write an issue before saving.'); return }
      if (!baseView.firstChild) { report(saveLine, 'Wait for the PDF page to open before saving the issue.'); return }
      if (!lastMark.length) { report(saveLine, 'Place a mark by clicking the page or use the centre pin.'); return }
      try {
        await enqueue(supportsRevisions ? 'revision_note' : 'event',
          { type: 'note', page: current.page, revision: viewed.id, message: text, mark: tool.value, points: lastMark }, () => {
          message.value = ''; lastMark = []; paint()
        })
      } catch (error) { report(saveLine, error.message) }
    }

    const point = (event) => {
      const rect = layer.getBoundingClientRect()
      const clamp = (value) => Math.max(0, Math.min(1, value))
      return [clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height)]
    }
    layer.onpointerdown = (event) => {
      if (!baseView.firstChild || event.button !== 0) return
      lastMark = [point(event)]
      drawing = tool.value !== 'pin'
      if (drawing) layer.setPointerCapture(event.pointerId)
      paint()
      scheduleDraft()
    }
    layer.onpointermove = (event) => {
      if (!drawing) return
      const end = point(event)
      if (tool.value !== 'ink') lastMark = [lastMark[0], end]
      else if (lastMark.length < 192) lastMark.push(end)
      else lastMark[lastMark.length - 1] = end
      paint()
      scheduleDraft()
    }
    layer.onpointerup = () => { drawing = false; void checkpoint() }
    layer.onpointercancel = () => { drawing = false; void checkpoint() }
    for (const input of [author, message, tool, selectedField, editValue, batchPages, imageSlot, fitMode, zoom, panX, panY]) {
      input.addEventListener('input', scheduleDraft)
      input.addEventListener('blur', () => { if (!stopped) void checkpoint() })
    }

    const editForm = node('form', { hidden: !canEdit }, field('Text field', selectedField), field('Corrected value', editValue),
      extendedEditor ? field('Apply to PDF pages', batchPages) : null,
      node('div', { class: 'actions' }, node('button', { type: 'submit' }, 'Save text correction'),
        button('Preview saved text edits', async () => {
          try {
            await sync()
            const result = await cleanResult()
            await showPage(current.page, result.blob)
          } catch (error) { report(pageStatus, error.message) }
        }), button('Show original page', () => showPage(current.page)),
        extendedEditor ? button('Reset field to source', async () => {
          try {
            const pages = selectedPages(batchPages.value, current.page, task.pages)
            await enqueue('patch', { type: 'patch', changes: pages.map((page) => ({ page, target: selectedField.value, value: null })),
              baseVersion: current.version }, () => { editValue.value = batchPages.value = '' })
          } catch (error) { report(saveLine, error.message) }
        }) : null))
    editForm.onsubmit = async (event) => {
      event.preventDefault()
      if (!editValue.value.trim()) { report(saveLine, 'Enter a corrected value.'); return }
      try {
        if (extendedEditor && batchPages.value.trim()) {
          const pages = selectedPages(batchPages.value.replaceAll('–', '-'), current.page, task.pages)
          const changes = pages.map((page) => ({ page, target: selectedField.value, value: editValue.value.trim() }))
          report(saveLine, 'Checking ' + pages.length + ' selected page(s) before saving…')
          const version = current.version
          await cleanResult(changes)
          if (!window.confirm('Apply this ' + textFields[selectedField.value].toLowerCase() + ' correction to pages ' + pages.join(', ') + '?')) return
          await enqueue('patch', { type: 'patch', changes, baseVersion: version }, () => { editValue.value = batchPages.value = '' })
          return
        }
        await enqueue('event', { type: 'edit', page: current.page, field: selectedField.value,
          value: editValue.value.trim(), baseVersion: current.version }, () => { editValue.value = '' })
      } catch (error) { report(saveLine, error.message) }
    }
    async function sourceBytes(kind) {
      return (await getFile(kind)).arrayBuffer()
    }
    async function cleanResult(preview = [], localAssets = {}) {
      const edits = proofChanges(current.entries, preview)
      if (!edits.length) return { blob: await getFile('pdf'), manifest }
      const assets = { ...localAssets }
      for (const { target, value } of edits) {
        if ((target !== 'portrait' && target !== 'logo') || assets[value.id]) continue
        if (!assetCache.has(value.id)) {
          assetCache.set(value.id, proofFile(context, 'assets/' + value.id, value)
            .catch((error) => { assetCache.delete(value.id); throw error }))
        }
        assets[value.id] = await assetCache.get(value.id)
      }
      const result = await run('clean', { pdf: await sourceBytes('pdf'), workbook: await sourceBytes('workbook'), manifest, edits, assets })
      return { blob: new Blob([result.pdf], { type: 'application/pdf' }), manifest: result.manifest }
    }

    const useImage = button('Use reviewed replacement', async () => {
      if (!replacementDraft || !replacementPreviewed || !author.value.trim()) {
        report(imageLine, 'Enter a reviewer name and preview the replacement on this page first.')
        return
      }
      const replacement = replacementDraft
      try {
        const value = { id: replacement.id, approvedCutout: replacement.cutout }
        await enqueue('patch', { type: 'patch', baseVersion: replacement.version,
          changes: [{ page: replacement.page, target: replacement.kind, value }] },
        () => { replacementDraft = undefined; replacementPreviewed = false; useImage.disabled = true; requestedImage.value = '' },
        replacement)
      } catch (error) { report(imageLine, error.message) }
    }, '')
    useImage.disabled = true

    async function previewImage() {
      try {
        useImage.disabled = true
        replacementPreviewed = false
        if (requestedImage.files[0]) {
          report(imageLine, 'Preparing the image and its placement…')
          const prepared = await run('prepare_image', { file: requestedImage.files[0], kind: imageSlot.value })
          replacementDraft = { ...prepared, id: crypto.randomUUID(), digest: await sha256(await prepared.blob.arrayBuffer()),
            page: current.page, version: current.version }
          requestedImage.value = ''
          await checkpoint()
        }
        if (!replacementDraft || replacementDraft.kind !== imageSlot.value || replacementDraft.page !== current.page) {
          throw new Error('Choose a replacement for this image and page.')
        }
        const image = replacementDraft
        const value = { id: image.id, size: image.blob.size, digest: image.digest, cutout: image.cutout }
        const result = await cleanResult([{ page: image.page, target: image.kind, value }], { [image.id]: image.blob })
        if (replacementDraft === image && await showPage(image.page, result.blob)) {
          image.version = current.version
          replacementPreviewed = true
          useImage.disabled = false
          report(imageLine, image.cutout ? 'Check the subject and cutout edges. Use the replacement to approve this exact cutout.'
            : 'Check the image before saving the replacement.')
        }
      } catch (error) { report(imageLine, error.message) }
    }

    function imageAdjustment() {
      if (![zoom, panX, panY].every((input) => input.value !== '' && input.checkValidity())) {
        throw new Error('Enter a valid zoom and position within the frame controls.')
      }
      return { page: current.page, target: imageSlot.value + 'Layout',
        value: { fit: fitMode.value, zoom: Number(zoom.value), x: Number(panX.value), y: Number(panY.value) } }
    }
    const imageEditor = extendedEditor ? node('details', { class: 'proof-image-editor' },
      node('summary', {}, 'Replace or adjust an image'),
      field('Image on this page', imageSlot),
      field('Replacement file', requestedImage),
      node('div', { class: 'actions' }, button('Preview replacement', previewImage), useImage,
        button('Clear replacement draft', () => {
          replacementDraft = undefined
          replacementPreviewed = false
          requestedImage.value = ''
          useImage.disabled = true
          report(imageLine, '')
          void checkpoint()
        })),
      node('div', { class: 'row' }, field('Fit mode', fitMode), field('Zoom (0.5–2)', zoom),
        field('Left / right (−1 to 1)', panX), field('Down / up (−1 to 1)', panY)),
      node('div', { class: 'actions' }, button('Preview frame adjustment', async () => {
        try { await showPage(current.page, (await cleanResult([imageAdjustment()])).blob) }
        catch (error) { report(imageLine, error.message) }
      }), button('Save frame adjustment', async () => {
        try { await enqueue('patch', { type: 'patch', changes: [imageAdjustment()], baseVersion: current.version }) }
        catch (error) { report(imageLine, error.message) }
      }, ''), button('Reset frame to source', async () => {
        try { await enqueue('patch', { type: 'patch', changes: [{ ...imageAdjustment(), value: null }], baseVersion: current.version }) }
        catch (error) { report(imageLine, error.message) }
      })), imageLine) : null
    requestedImage.onchange = () => { replacementPreviewed = false; useImage.disabled = true }
    imageSlot.onchange = () => { replacementPreviewed = false; useImage.disabled = true }

    const inviteArea = node('div', { class: 'proof-invites' })
    const copiedLink = node('input', { readonly: true, hidden: true, 'aria-label': 'Generated invitation link' })
    async function refreshInvites() {
      if (!context.owner) return
      const invites = await proofCall(context, 'invites')
      inviteArea.replaceChildren(...invites.map((invite) => node('div', { class: 'actions' },
        node('span', {}, (invite.role === 'edit' ? 'Editing' : 'Proofreading') + ' · ' +
          (invite.revoked ? 'revoked' : invite.windows + ' of 2 windows · expires ' + new Date(invite.expires).toLocaleDateString())),
        invite.revoked ? null : button('Revoke', async () => {
          try { await proofCall(context, 'revoke', { id: invite.id }); await refreshInvites() }
          catch (error) { report(line, error.message) }
        }))))
    }
    const inviteButton = (name, inviteRole) => button(name, async () => {
      try {
        const secret = randomSecret()
        await proofCall(context, 'invite', { role: inviteRole, secret })
        copiedLink.hidden = false
        copiedLink.value = proofUrl(secret).href
        copiedLink.select()
        try { await navigator.clipboard.writeText(copiedLink.value); report(line, 'Link copied.') }
        catch { report(line, 'Copy the selected link to share it.') }
        await refreshInvites()
      } catch (error) { report(line, error.message) }
    })

    async function publishRevision() {
      if (publishing) return
      publishing = true
      publishButton.disabled = true
      try {
        if (hasOpenDraft()) throw new Error('Save or clear the open draft before publishing.')
        await sync()
        await refreshPublished()
        if (!receivedHandoff()) throw new Error('A reviewer must send a handoff before publishing an update.')
        if (!current.entries.some(({ data, version }) => ['edit','patch'].includes(data.type) &&
          version > (published.version ?? 0))) {
          throw new Error('Save at least one new correction before publishing an update.')
        }
        if (!publishAttempt || publishAttempt.version !== current.version) {
          const version = current.version
          report(publishLine, 'Rendering the revised proof…')
          const result = await cleanResult()
          const json = new Blob([JSON.stringify(result.manifest)], { type: 'application/json' })
          publishAttempt = { revision: crypto.randomUUID(), version, files: { pdf: result.blob, manifest: json } }
        }
        const { revision, version, files: revised } = publishAttempt
        const pending = await proofCall(context, 'revision_pending')
        if (pending.id && (pending.id !== revision || pending.discarding)) {
          report(publishLine, 'Removing the earlier unfinished upload…')
          await proofCall(context, 'revision_discard', { revision: pending.id })
        }
        const descriptor = {}
        for (const [kind, blob] of Object.entries(revised)) {
          descriptor[kind] = { size: blob.size, digest: await sha256(await blob.arrayBuffer()) }
        }
        await proofCall(context, 'revision_start', { revision, version, ...descriptor })
        const total = Object.values(revised).reduce((sum, file) => sum + Math.ceil(file.size / partSize), 0)
        let uploaded = 0
        for (const [kind, blob] of Object.entries(revised)) {
          for (let offset = 0; offset < blob.size; offset += partSize) {
            await uploadPart(context, 'revisions/' + revision + '/' + kind, offset / partSize, blob.slice(offset, offset + partSize))
            report(publishLine, 'Uploading revised proof ' + ++uploaded + ' of ' + total + ' parts…')
          }
        }
        const live = await proofCall(context, 'revision_publish', { revision })
        publishAttempt = undefined
        currentReceipt = undefined
        receipt.replaceChildren()
        await updateEntries()
        await refreshPublished()
        report(publishLine, 'Proof ' + live.number + ' published on the existing review links.')
      } catch (error) { report(publishLine, error.message) }
      finally { publishing = false; publishButton.disabled = false }
    }
    const publishButton = button('Publish corrected proof', publishRevision, '')

    async function prepareFinish(outcome) {
      try {
        receipt.replaceChildren()
        currentReceipt = undefined
        if (hasOpenDraft()) {
          throw new Error('Save or clear the open draft before preparing the completion PDF.')
        }
        await sync()
        if (!receivedHandoff()) throw new Error('A reviewer must send a handoff for the current proof first.')
        await refreshPublished()
        const version = current.version
        report(line, 'Preparing the completion PDF…')
        const result = outcome === 'marked'
          ? { blob: new Blob([await run('marked', {
            pdf: published.id ? await (await proofFile(context, revisionKind(published), published.pdf)).arrayBuffer() : await sourceBytes('pdf'),
            notes: current.entries.map(({ data }) => data).filter(({ type }) => type === 'note').map((note) =>
              ({ ...note, priorProof: (note.revision ?? null) !== published.id })),
          })], { type: 'application/pdf' }) }
          : await cleanResult()
        const digest = await sha256(await result.blob.arrayBuffer())
        const { id } = await proofCall(context, 'download_start', { outcome, digest, version })
        currentReceipt = { id, digest, ...result, name: outcome === 'marked' ? 'PIBM-Proofreading-Marked.pdf' : 'PIBM-Placement-Corrected.pdf' }
        showSaveOptions(currentReceipt)
        report(line, 'The completion PDF is ready to save.')
      } catch (error) { report(line, error.message) }
    }

    function showSaveOptions(item) {
      const verification = node('input', { type: 'file', accept: '.pdf', hidden: true })
      const save = button('Save completion PDF', async () => {
        if (item !== currentReceipt) return
        if (typeof window.showSaveFilePicker !== 'function') {
          saveBlob(item.blob, item.name)
          verification.hidden = false
          report(line, 'Select your downloaded PDF to verify the save.')
          return
        }
        try {
          const handle = await window.showSaveFilePicker({
            suggestedName: item.name, types: [{ description: 'PDF document', accept: { 'application/pdf': ['.pdf'] } }],
          })
          const writer = await handle.createWritable()
          try { await writer.write(item.blob); await writer.close() }
          catch (error) { await writer.abort().catch(() => {}); throw error }
          await verifySaved(item, await handle.getFile())
        } catch (error) {
          report(line, error.name === 'AbortError' ? 'Save canceled. The proof stays open.' : error.message)
        }
      }, '')
      verification.onchange = async () => {
        try { if (verification.files[0]) await verifySaved(item, verification.files[0]) }
        catch (error) { report(line, error.message) }
        finally { verification.value = '' }
      }
      receipt.replaceChildren(save, verification)
      if (item.manifest) receipt.append(button('Save updated manifest', () =>
        saveBlob(new Blob([JSON.stringify(item.manifest, null, 2)], { type: 'application/json' }), 'PIBM-Page-Manifest.json')))
    }

    async function verifySaved(item, file) {
      if (item !== currentReceipt || file.size !== item.blob.size || await sha256(await file.arrayBuffer()) !== item.digest) {
        throw new Error('That file does not match the completion PDF.')
      }
      await proofCall(context, 'download_saved', { id: item.id, digest: item.digest })
      report(line, 'PDF saved. Confirm separately when you are ready to delete this task’s working files.')
      receipt.querySelector('[data-confirm-finish]')?.remove()
      const confirm = button('Complete task and delete working files', async () => {
        if (item !== currentReceipt || !window.confirm('Complete this task? Studio will delete its online PDFs, workbook, review notes, and links. Your saved PDF stays on this device.')) return
        confirm.disabled = true
        try {
          await proofCall(context, 'finish', { id: item.id, confirmed: true })
          stopView()
          await taskList(main)
        } catch (error) {
          report(line, error.message)
          confirm.disabled = false
        }
      }, '')
      confirm.dataset.confirmFinish = 'true'
      receipt.append(confirm)
    }

    async function reconnect() {
      if (stopped) return
      try {
        if (!context.owner) {
          try { await proofCall(context, 'heartbeat') }
          catch (error) {
            if (error.status !== 410) throw error
            await proofCall(context, 'claim')
          }
        }
        await sync()
        await refreshPublished()
        if (context.owner) await refreshInvites()
      } catch (error) {
        if (stopped) return
        if (!context.owner && error.status === 403) {
          await checkpoint()
          stopView()
          main.replaceChildren(card('Review link closed',
            node('p', {}, 'This link no longer gives access. Submitted work stays with the task. Any unsent draft is saved on this device if local autosave is available.')))
        } else {
          report(saveLine, error.message + ' Pending work stays on this device.')
        }
      }
    }
    function leave() {
      if (!context.owner) return proofCall(context, 'release', {}, { keepalive: true }).catch(() => {})
    }
    const off = () => void checkpoint()
    stopView = () => {
      stopped = true
      clearTimeout(draftTimer)
      clearInterval(heartbeat)
      previewController?.abort()
      window.removeEventListener('online', reconnect)
      window.removeEventListener('pagehide', leave)
      document.removeEventListener('visibilitychange', off)
    }
    window.addEventListener('online', reconnect)
    window.addEventListener('pagehide', leave)
    document.addEventListener('visibilitychange', off)
    heartbeat = setInterval(reconnect, 8000)

    const controls = node('div', { class: 'actions proof-page-nav' },
      button('Previous', () => navigate(current.page - 1)), pageInput, button('Next', () => navigate(current.page + 1)),
      button('Reload page', () => showPage(current.page)),
      supportsRevisions ? button('View original proof', () => switchProof(originalProof)) : null,
      supportsRevisions ? button('View latest proof', () => switchProof(published)) : null)
    pageInput.onchange = () => navigate(Number(pageInput.value))
    const top = card(task.label, node('p', {}, role === 'owner' ? 'Owner workspace' : role === 'edit' ? 'Proofreading and editing link' : 'Proofreading link'),
      node('div', { class: 'actions' },
        context.owner ? button('Task list', () => { stopView(); void taskList(main) }) : button('Leave review', async () => {
          await checkpoint()
          await leave()
          stopView()
          main.replaceChildren(card('Review window closed', button('Reopen link', () => location.reload())))
        }),
        context.owner ? inviteButton('Create proofreading link', 'review') : null,
        context.owner ? inviteButton('Create editing link', 'edit') : null),
      line, copiedLink, inviteArea)
    const activity = card('Issues and handoff', handoff, saveLine, conflictControls, draftLine, noteForm, editForm, imageEditor,
      node('div', { class: 'actions' }, button('Sync now', reconnect), context.owner ? null : button('Send handoff', async () => {
        try {
          if (hasOpenDraft()) throw new Error('Save or clear the open draft before handoff.')
          if (!author.value.trim()) { author.focus(); throw new Error('Enter a reviewer name.') }
          const revision = viewed.id
          await sync()
          await proofCall(context, 'handoff', { id: crypto.randomUUID(), author: author.value.trim(), revision })
          await updateEntries()
        } catch (error) { report(saveLine, error.message) }
      })), timeline)
    const finish = context.owner ? card('Finish task',
      supportsRevisions ? node('div', { class: 'actions' }, publishButton, publishLine) : null,
      node('div', { class: 'actions' }, button('Prepare marked PDF for manual editing', () => prepareFinish('marked')),
        button('Prepare final Studio PDF', () => prepareFinish('clean'))), receipt) : null

    main.replaceChildren(top, node('div', { class: 'proof-columns' },
      card('Placement PDF', controls, revisionLine, pageStatus, preview), pane.view), activity)
    if (finish) main.append(finish)
    const recover = await readDraft(draftScope).catch(() => undefined)
    if (recover) {
      author.value = recover.author || author.value
      message.value = recover.message || ''
      tool.value = recover.tool || 'pin'
      selectedField.value = recover.field || 'name'
      editValue.value = recover.value || ''
      batchPages.value = recover.batch || ''
      imageSlot.value = recover.slot || 'portrait'
      if (recover.layout) [fitMode.value, zoom.value, panX.value, panY.value] = recover.layout
      replacementDraft = recover.replacement
      lastMark = recover.points || []
      current.page = Math.min(task.pages, recover.page || 1)
      if (supportsRevisions && hasOpenDraft() && recover.proof?.number) {
        viewed = recover.proof
        reader = pdfRanges(context, revisionKind(viewed))
      }
      if (hasOpenDraft()) report(draftLine, 'Recovered the previous draft on this device.')
    }
    showRevisionState()
    void showPage(current.page)
    pane.jump()
    attemptSync()
    void refreshInvites().catch((error) => report(line, error.message))
  } catch (error) {
    report(line, error.message)
    main.querySelector('.proof-card')?.append(button('Retry', () => openReview(main, context, localFiles)))
  }
}

export function startWorkspace(source) {
  const main = document.querySelector('main')
  const url = new URL(location.href)
  const guest = url.searchParams.has('guest')
  if (source) history.replaceState(null, '', proofUrl())
  document.getElementById('templateLink').hidden = true
  main.classList.add('proof-workspace')
  if (!configured) {
    main.replaceChildren(card('Proofreading setup', node('p', {}, 'Add the Supabase Project URL and publishable key to .env.local.')))
    return
  }
  if (!guest) {
    if (ownerSession()) void taskList(main, source)
    else ownerSignIn(main, source)
    return
  }
  const line = status()
  const inviteKey = 'studio-proof-active-invite'
  const invite = new URLSearchParams(url.hash.slice(1)).get('invite') || sessionStorage.getItem(inviteKey)
  if (/^[a-f0-9]{64}$/.test(invite || '')) {
    sessionStorage.setItem(inviteKey, invite)
    history.replaceState(null, '', url.pathname + url.search)
  }
  let context
  const open = async () => {
    try {
      if (!invite) throw new Error('Open the original proofreading link to continue.')
      report(line, 'Reserving a review window…')
      context ??= await openGuest(invite)
      const claim = await proofCall(context, 'claim')
      await openReview(main, context, undefined, claim)
    } catch (error) { report(line, error.message) }
  }
  main.replaceChildren(card('Open shared proof', line, button('Retry', open)))
  void open()
}
