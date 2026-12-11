import './style.css'
import templateUrl from './output/pdf/placement-template.pdf?url'

const $ = (id) => document.getElementById(id)
$('templateLink').href = templateUrl
let worker
let validWorkbook = false
let studentCount = 0
let busy = false
let batches = []
let currentIssues = []
let issuePage = 0
let cutoutReview
const issuePageSize = 30
const photoChoices = new Map()
const downloadUrls = new Set()

function resetDownloads() {
  for (const url of downloadUrls) URL.revokeObjectURL(url)
  downloadUrls.clear()
  for (const id of ['pdf', 'manifest', 'report']) {
    $(id).hidden = true
    $(id).removeAttribute('href')
  }
}

function addDownload(id, contents, type) {
  const url = URL.createObjectURL(new Blob([contents], { type }))
  downloadUrls.add(url)
  $(id).href = url
  $(id).hidden = false
}

function renderIssuePage() {
  const start = issuePage * issuePageSize
  const end = Math.min(start + issuePageSize, currentIssues.length)
  $('issuesCount').textContent = currentIssues.length
    ? currentIssues.length.toLocaleString() + ' blocking issue(s). Showing ' + (start + 1) + '–' + end + '.'
    : ''
  $('issueList').start = start + 1
  $('issueNavigation').hidden = currentIssues.length <= issuePageSize
  $('previousIssues').disabled = issuePage === 0
  $('nextIssues').disabled = end >= currentIssues.length
  $('issueList').replaceChildren(...currentIssues.slice(start, end).map((issue) => {
    const item = document.createElement('li')
    const where = [issue.sheet, issue.row && 'row ' + issue.row, issue.batch, issue.name, issue.roll].filter(Boolean)
    item.textContent = (where.length ? where.join(' · ') + ' — ' : '') + issue.message
    if (issue.review) {
      const { rowId, choices } = issue.review
      const label = document.createElement('label')
      label.textContent = 'Choose portrait for ' + issue.name + ' (row ' + issue.row + ')'
      const select = document.createElement('select')
      select.add(new Option('Choose a matching file', ''))
      for (const choice of choices) select.add(new Option(choice.label, choice.id))
      const savedChoice = photoChoices.get(rowId)
      if (choices.some((choice) => choice.id === savedChoice)) select.value = savedChoice
      select.onchange = () => {
        if (select.value) photoChoices.set(rowId, select.value)
        else photoChoices.delete(rowId)
      }
      label.append(select)
      item.append(label)
    }
    return item
  }))
}

$('previousIssues').onclick = () => { issuePage--; renderIssuePage() }
$('nextIssues').onclick = () => { issuePage++; renderIssuePage() }

function showIssues(issues) {
  currentIssues = issues
  issuePage = 0
  $('issues').hidden = !issues.length
  $('reviewHint').hidden = !issues.some((issue) => issue.review)
  renderIssuePage()
  if (issues.length) addDownload('report', JSON.stringify(issues.map(({ sheet, row, roll, name, batch, message, review }) =>
    ({ sheet, row, roll, name, batch, message, matchingFiles: review?.choices.map(({ label }) => label) })), null, 2), 'application/json')
}

function folderFields(name, description) {
  const section = document.createElement('fieldset')
  section.className = 'source'
  section.innerHTML = '<legend></legend><label>Local folder<input type="file" webkitdirectory multiple></label>'
    + '<label>Public Google Drive folder link<input type="url" placeholder="https://drive.google.com/drive/folders/…"></label>'
  section.querySelector('legend').textContent = name
  if (description) {
    const hint = document.createElement('p')
    hint.textContent = description
    section.append(hint)
  }
  return section
}

function setupSources(batchNames) {
  batches = batchNames
  $('portraitSources').replaceChildren(...batches.map((batch) => folderFields('Batch ' + batch)))
  $('logoSource').replaceChildren(folderFields('Shared company logos', 'Match the company name exactly or set Logo File in Excel.'))
}

function setBusy(state) {
  busy = state
  for (const input of document.querySelectorAll('main input, main select')) input.disabled = state
  $('generate').disabled = state || !validWorkbook
  $('cancel').hidden = !state
  if (cutoutReview) updateCutoutControls()
}

function clearCutoutReview() {
  cutoutReview = undefined
  $('cutoutReview').hidden = true
  $('cutoutStudent').replaceChildren()
  $('cutoutPreview').replaceChildren()
}

function discardGeneratedWork() {
  if (cutoutReview) worker?.postMessage({ action: 'discardCutouts' })
  clearCutoutReview()
  resetDownloads()
  showIssues([])
  $('jobStatus').textContent = ''
}

function updateCutoutControls() {
  const { entries, index, preview, deciding } = cutoutReview
  const current = entries[index]
  const approved = entries.filter((entry) => entry.decision === 'approved').length
  const navigating = busy || preview === 'loading' || deciding
  $('cutoutCount').textContent = approved.toLocaleString() + ' of ' + entries.length.toLocaleString() + ' new cutouts approved'
  $('cutoutStudent').disabled = navigating
  $('previousCutout').disabled = navigating || index === 0
  $('nextCutout').disabled = navigating || index === entries.length - 1
  $('approveCutout').disabled = navigating || preview !== 'ready'
  $('approveCutout').textContent = current.decision === 'approved' ? 'Undo approval' : 'Approve cutout'
  $('replaceCutout').disabled = navigating || preview !== 'ready' || current.decision === 'replace'
  $('retryCutout').hidden = preview !== 'error'
  $('exportReviewed').disabled = navigating || approved !== entries.length
}

function requestCutoutPreview(index) {
  if (!cutoutReview || index < 0 || index >= cutoutReview.entries.length) return
  cutoutReview.index = index
  cutoutReview.preview = 'loading'
  const entry = cutoutReview.entries[index]
  $('cutoutStudent').selectedIndex = index
  $('currentCutout').textContent = entry.studentName + ' · Batch ' + entry.batch + ' · PDF page ' + entry.page + ' · ' + entry.portrait
  $('cutoutStatus').textContent = 'Rendering the page preview…'
  $('cutoutPreview').replaceChildren()
  updateCutoutControls()
  worker.postMessage({ action: 'previewCutout', reviewId: cutoutReview.id, page: entry.page })
}

function reviewCutouts(data) {
  cutoutReview = { id: data.reviewId, entries: data.entries, index: 0, preview: '', deciding: false }
  $('cutoutStudent').replaceChildren(...data.entries.map((entry) => new Option(
    entry.studentName + ' · Batch ' + entry.batch + ' · Page ' + entry.page,
  )))
  $('cutoutReview').hidden = false
  requestCutoutPreview(0)
  $('cutoutReview').scrollIntoView({ block: 'start' })
}

function describeCutout(entry) {
  $('cutoutStatus').textContent = {
    approved: 'Cutout approved.',
    replace: 'Replace this portrait in its source folder and run the check again.',
    pending: 'Check the edges and placement on the template.',
  }[entry.decision]
}

async function showCutoutPreview(data) {
  const review = cutoutReview
  const entry = review?.entries[review.index]
  if (!entry || data.reviewId !== review.id || data.page !== entry.page) return
  try {
    if (data.type === 'cutoutPreviewError') throw new Error(data.message)
    const { renderCutoutPreview } = await import('./cutout-preview.js')
    const canvas = await renderCutoutPreview(data.pdf)
    if (cutoutReview !== review || review.entries[review.index] !== entry) return
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('aria-label', 'Placement template preview for ' + entry.studentName)
    $('cutoutPreview').replaceChildren(canvas)
    review.preview = 'ready'
    describeCutout(entry)
  } catch (error) {
    if (cutoutReview !== review) return
    review.preview = 'error'
    $('cutoutStatus').textContent = 'Could not show this template preview. ' + error.message
  }
  updateCutoutControls()
}

function decideCutout(decision) {
  if (!cutoutReview || cutoutReview.preview !== 'ready' || cutoutReview.deciding || busy) return
  const entry = cutoutReview.entries[cutoutReview.index]
  cutoutReview.deciding = true
  updateCutoutControls()
  worker.postMessage({ action: 'decideCutout', reviewId: cutoutReview.id, page: entry.page, decision })
}

$('cutoutStudent').onchange = (event) => requestCutoutPreview(event.target.selectedIndex)
$('previousCutout').onclick = () => requestCutoutPreview(cutoutReview.index - 1)
$('nextCutout').onclick = () => requestCutoutPreview(cutoutReview.index + 1)
$('retryCutout').onclick = () => requestCutoutPreview(cutoutReview.index)
$('approveCutout').onclick = () => decideCutout(cutoutReview.entries[cutoutReview.index].decision === 'approved' ? 'pending' : 'approved')
$('replaceCutout').onclick = () => decideCutout('replace')
$('exportReviewed').onclick = () => {
  if (!cutoutReview || busy || cutoutReview.entries.some((entry) => entry.decision !== 'approved')) return
  setBusy(true)
  worker.postMessage({ action: 'exportCutouts', reviewId: cutoutReview.id })
}

function makeWorker() {
  const active = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
  active.onmessage = ({ data }) => {
    if (active !== worker) return
    if (data.type === 'progress') {
      $('progress').hidden = false
      $('progress').max = data.total || 1
      $('progress').value = data.done
      $('jobStatus').textContent = data.status + ' · ' + data.done.toLocaleString() + ' / ' + data.total.toLocaleString()
      return
    }
    if (data.type === 'cutoutPreview' || data.type === 'cutoutPreviewError') {
      void showCutoutPreview(data)
      return
    }
    if (data.type === 'cutoutDecision') {
      const review = cutoutReview
      if (review?.id !== data.reviewId) return
      const entry = review.entries[review.index]
      if (entry.page !== data.page) return
      entry.decision = data.decision
      review.deciding = false
      describeCutout(entry)
      updateCutoutControls()
      return
    }
    setBusy(false)
    $('progress').hidden = true
    if (data.type === 'workbook') {
      studentCount = data.count
      validWorkbook = !data.issues.length
      $('generate').disabled = !validWorkbook
      $('workbookStatus').textContent = data.count.toLocaleString() + ' student rows · ' + data.batches.length
        + ' batches' + (data.recognizedSheets.length ? '. Imported sheets: ' + data.recognizedSheets.join(', ') : '')
        + (data.ignoredSheets.length ? '. Skipped sheets: ' + data.ignoredSheets.join(', ') : '')
      $('assets').hidden = !validWorkbook
      $('export').hidden = false
      setupSources(data.batches)
      showIssues(data.issues)
    } else if (data.type === 'issues') {
      $('jobStatus').textContent = 'Quality checks blocked this export.'
      showIssues(data.issues)
    } else if (data.type === 'reviewCutouts') {
      $('jobStatus').textContent = 'Review the new cutouts below before exporting.'
      reviewCutouts(data)
    } else if (data.type === 'finished') {
      clearCutoutReview()
      $('jobStatus').textContent = data.manifest.pages.length.toLocaleString() + ' pages passed the quality checks.'
      addDownload('pdf', data.pdf, 'application/pdf')
      addDownload('manifest', JSON.stringify(data.manifest, null, 2), 'application/json')
    } else if (data.type === 'fatal') {
      $('jobStatus').textContent = data.message
      $('export').hidden = false
    }
  }
  active.onerror = (event) => {
    if (active !== worker) return
    clearCutoutReview()
    setBusy(false)
    $('export').hidden = false
    $('progress').hidden = true
    $('jobStatus').textContent = event.message || 'The browser worker stopped. Re-import the workbook.'
  }
  return active
}

function importWorkbook() {
  const file = $('workbook').files[0]
  if (!file || busy) return
  worker?.terminate()
  worker = makeWorker()
  photoChoices.clear()
  clearCutoutReview()
  resetDownloads()
  showIssues([])
  validWorkbook = false
  $('assets').hidden = true
  $('export').hidden = false
  $('jobStatus').textContent = ''
  $('workbookStatus').textContent = 'Reading ' + file.name + '…'
  setBusy(true)
  worker.postMessage({ action: 'import', file, defaultBatch: $('defaultBatch').value })
}

$('workbook').onchange = importWorkbook
$('defaultBatch').onchange = importWorkbook
$('portraitSources').addEventListener('change', () => {
  photoChoices.clear()
  discardGeneratedWork()
})
$('logoSource').addEventListener('change', discardGeneratedWork)
$('cutoff').oninput = discardGeneratedWork

function sourceFrom(container) {
  return {
    files: [...container.querySelector('input[type=file]').files],
    link: container.querySelector('input[type=url]').value.trim(),
  }
}

$('generate').onclick = () => {
  if (!validWorkbook || busy) return
  clearCutoutReview()
  resetDownloads()
  showIssues([])
  setBusy(true)
  $('jobStatus').textContent = 'Preparing ' + studentCount.toLocaleString() + ' students…'
  worker.postMessage({
    action: 'generate', date: $('cutoff').value.trim(), photoChoices,
    sources: [...$('portraitSources').children].map((section, i) => ({ batch: batches[i], ...sourceFrom(section) })),
    logos: sourceFrom($('logoSource').firstElementChild),
  })
}

$('cancel').onclick = () => {
  worker?.terminate()
  worker = undefined
  validWorkbook = false
  $('progress').hidden = true
  setBusy(false)
  importWorkbook()
}
