import './style.css'
import templateUrl from './output/pdf/placement-template.pdf?url'

const $ = (id) => document.getElementById(id)
$('templateLink').href = templateUrl
let worker
let validWorkbook = false
let studentCount = 0
let busy = false
let batches = []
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

function showIssues(issues) {
  $('issues').hidden = !issues.length
  $('issuesCount').textContent = issues.length ? issues.length.toLocaleString() + ' blocking issue(s). The list shows up to 30.' : ''
  $('issueList').replaceChildren(...issues.slice(0, 30).map((issue) => {
    const item = document.createElement('li')
    const where = [issue.sheet, issue.row && 'row ' + issue.row, issue.roll].filter(Boolean)
    item.textContent = (where.length ? where.join(' · ') + ' — ' : '') + issue.message
    return item
  }))
  if (issues.length) addDownload('report', JSON.stringify(issues.map(({ sheet, row, roll, message }) =>
    ({ sheet, row, roll, message })), null, 2), 'application/json')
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
  for (const input of document.querySelectorAll('main input')) input.disabled = state
  $('generate').disabled = state || !validWorkbook
  $('cancel').hidden = !state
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
    } else if (data.type === 'finished') {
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

function sourceFrom(container) {
  return {
    files: [...container.querySelector('input[type=file]').files],
    link: container.querySelector('input[type=url]').value.trim(),
  }
}

$('generate').onclick = () => {
  if (!validWorkbook || busy) return
  resetDownloads()
  showIssues([])
  setBusy(true)
  $('jobStatus').textContent = 'Preparing ' + studentCount.toLocaleString() + ' students…'
  worker.postMessage({
    action: 'generate', date: $('cutoff').value.trim(),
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
