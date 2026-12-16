import { describeFiles, initBuilder, present, reviewCount, showReview, sourceFields } from './studio-ui.js'
import templateUrl from './output/pdf/placement-template.pdf?url'

const $ = (id) => document.getElementById(id)
$('templateLink').href = templateUrl
initBuilder()
let worker
let validWorkbook = false
let studentCount = 0
let busy = false
let batches = []
let currentIssues = []
let issuePage = 0
let currentMatches = []
let matchPage = 0
let logoReviewEntries = []
let logoReviewFiles = []
let logoReviewPage = 0
let excludedPage = 0
let reviewFiles = new Map()
let cutoutReview
let finishedPdf
let finishedManifest
let matchReviewId
let draftMatchReview = false
let matchPreview
let nextMatchRequest = 0
const issuePageSize = 30
const photoChoices = new Map()
const uncheckedPhotoChoices = new Set()
const logoChoices = new Map()
const uncheckedLogoChoices = new Set()
const excludedStudents = new Map()
const downloadUrls = new Set()

function resetDownloads() {
  finishedPdf = undefined
  finishedManifest = undefined
  $('shareProof').hidden = true
  closeMatchPreview()
  for (const url of downloadUrls) URL.revokeObjectURL(url)
  downloadUrls.clear()
  for (const id of ['pdf', 'manifest', 'report']) {
    $(id).hidden = true
    $(id).removeAttribute('href')
  }
}

function addDownload(id, contents, type) {
  const blob = new Blob([contents], { type })
  const url = URL.createObjectURL(blob)
  downloadUrls.add(url)
  $(id).href = url
  $(id).hidden = false
  return blob
}

const searchKey = (value) => value.trim().normalize('NFKC').toLowerCase()

function choosePhoto(rowId, id) {
  if (id) {
    photoChoices.set(rowId, id)
    uncheckedPhotoChoices.add(rowId)
  } else {
    photoChoices.delete(rowId)
    uncheckedPhotoChoices.delete(rowId)
  }
  invalidateBuild('Portrait choice updated. Select Check and build PDF to apply it.')
}

function invalidateBuild(message) {
  discardReview()
  clearCutoutReview()
  resetDownloads()
  $('jobStatus').textContent = message
  renderIssuePage()
  renderMatchPage()
  renderLogoReview()
  present($('reviews').hidden ? 'setup' : 'review')
}

function exclusionButton(entry, restore = false) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'secondary'
  button.dataset.studentSelection = ''
  button.dataset.icon = restore ? 'corner-up-left' : 'user-minus'
  button.textContent = restore ? 'Restore student' : 'Exclude from PDF'
  const name = entry.name || entry.studentName
  button.setAttribute('aria-label', restore ? 'Restore ' + name : 'Exclude ' + name + ' from PDF')
  button.disabled = busy
  button.onclick = () => setExclusion(entry, !restore)
  return button
}

function setExclusion(entry, exclude) {
  if (busy || !entry.rowId) return
  if (exclude) excludedStudents.set(entry.rowId, entry)
  else excludedStudents.delete(entry.rowId)
  const name = entry.name || entry.studentName
  const change = exclude ? name + ' will be excluded.' : name + ' was restored.'
  invalidateBuild(change + (includedCount() ? ' Select Check and build PDF to apply it.' : ' Restore at least one student to build a PDF.'))
  updateBuildButton()
  renderExcludedStudents()
  if ($('reviews').hidden) present('setup')
}

function renderExcludedStudents() {
  const entries = [...excludedStudents.values()]
  excludedPage = withinList(excludedPage, entries.length)
  const start = excludedPage * issuePageSize
  const end = Math.min(start + issuePageSize, entries.length)
  $('excludedStudents').hidden = !entries.length
  reviewCount('excludedStudents', entries.length)
  $('excludedCount').textContent = entries.length ? entries.length.toLocaleString() + ' of ' + studentCount.toLocaleString()
    + ' students excluded from this PDF.' : ''
  $('excludedNavigation').hidden = entries.length <= issuePageSize
  $('previousExcluded').disabled = excludedPage === 0
  $('nextExcluded').disabled = end >= entries.length
  $('excludedList').replaceChildren(...entries.slice(start, end).map((entry) => {
    const item = document.createElement('li')
    const name = document.createElement('strong')
    name.textContent = entry.name || entry.studentName
    const location = document.createElement('p')
    location.textContent = [entry.batch && 'Batch ' + entry.batch, entry.sheet, 'row ' + entry.row, entry.roll].filter(Boolean).join(' · ')
    item.append(name, location, exclusionButton(entry, true))
    return item
  }))
}

const withinList = (page, count) => Math.min(page, Math.max(0, Math.ceil(count / issuePageSize) - 1))
$('previousExcluded').onclick = () => { excludedPage--; renderExcludedStudents() }
$('nextExcluded').onclick = () => { excludedPage++; renderExcludedStudents() }

function photoPicker(batch, rowId, automaticChoice) {
  return assetPicker({
    files: reviewFiles.get(searchKey(batch)) || [], selected: photoChoices.get(rowId) || automaticChoice,
    title: automaticChoice ? 'Choose a different photo' : 'Choose a file from this batch',
    searchLabel: 'Search this batch’s filenames', fieldLabel: 'Portrait file', noun: 'portrait',
    onSelect: (id) => choosePhoto(rowId, id),
  })
}

function assetPicker({ files, selected, title, searchLabel, fieldLabel, noun, onSelect }) {
  if (!files.length) return ''
  const picker = document.createElement('details')
  const summary = document.createElement('summary')
  summary.textContent = title
  summary.dataset.icon = 'file-search'
  picker.className = 'photo-picker'
  picker.append(summary)
  picker.addEventListener('toggle', () => {
    if (!picker.open) return
    const search = document.createElement('input')
    search.type = 'search'
    const select = document.createElement('select')
    const hint = document.createElement('p')
    hint.setAttribute('role', 'status')
    const apply = document.createElement('button')
    apply.type = 'button'
    apply.className = 'secondary'
    apply.textContent = 'Use selected ' + noun
    apply.disabled = true
    const field = (name, control) => {
      const label = document.createElement('label')
      label.append(name, control)
      return label
    }
    const update = () => {
      const words = searchKey(search.value).split(/\s+/u)
      const matching = files.filter(({ label }) => words.every((word) => searchKey(label).includes(word)))
      const visible = matching.slice(0, 30)
      const selectedFile = matching.find(({ id }) => id === selected)
      if (selectedFile && !visible.includes(selectedFile)) visible.splice(29, 1, selectedFile)
      select.replaceChildren(new Option('Choose a ' + noun, ''), ...visible.map(({ id, label }) => new Option(label, id)))
      if (selectedFile) select.value = selected
      hint.textContent = matching.length > 30 ? 'Showing 30 files. Use the search to narrow the list.'
        : matching.length ? '' : 'No files found for this search.'
      select.disabled = busy || !matching.length
      apply.disabled = true
    }
    search.oninput = update
    select.onchange = () => { apply.disabled = busy || !select.value || select.value === selected }
    apply.onclick = () => {
      if (!busy && select.value) onSelect(select.value)
    }
    picker.append(field(searchLabel, search), hint, field(fieldLabel, select), apply)
    update()
  }, { once: true })
  return picker
}

function renderIssuePage() {
  const issues = currentIssues.filter((issue) => !excludedStudents.has(issue.rowId))
  issuePage = withinList(issuePage, issues.length)
  const start = issuePage * issuePageSize
  const end = Math.min(start + issuePageSize, issues.length)
  $('issues').hidden = !issues.length
  reviewCount('issues', issues.length)
  $('reviewHint').hidden = !issues.some((issue) => issue.review)
  $('issuesCount').textContent = issues.length
    ? issues.length.toLocaleString() + (issues.length === 1 ? ' blocking issue' : ' blocking issues') + ' · Showing ' + (start + 1) + '–' + end
    : ''
  $('issueList').start = start + 1
  $('issueNavigation').hidden = issues.length <= issuePageSize
  $('previousIssues').disabled = issuePage === 0
  $('nextIssues').disabled = end >= issues.length
  $('issueList').replaceChildren(...issues.slice(start, end).map((issue) => {
    const item = document.createElement('li')
    const waitingForCheck = issue.review && uncheckedPhotoChoices.has(issue.rowId)
    item.classList.toggle('review-required', !waitingForCheck)
    const where = [issue.batch, issue.sheet, issue.row && 'Row ' + issue.row, issue.roll].filter(Boolean)
    const message = document.createElement('p')
    message.textContent = issue.message
    item.append(reviewHeading(issue.name || 'Workbook issue', where.join(' · '),
      reviewStatus(waitingForCheck ? 'Selection to recheck' : 'Action required'), issue.name ? 'user-round' : 'book-open'), message)
    if (issue.review) {
      const { rowId, choices } = issue.review
      const label = document.createElement('label')
      label.textContent = 'Choose portrait for ' + issue.name + ' (row ' + issue.row + ')'
      const select = document.createElement('select')
      select.add(new Option('Choose a matching file', ''))
      for (const choice of choices) select.add(new Option(choice.label + (choice.confidence ? ' · ' + choice.confidence + '% name match' : ''), choice.id))
      const savedChoice = photoChoices.get(rowId)
      if (choices.some((choice) => choice.id === savedChoice)) select.value = savedChoice
      select.onchange = () => {
        if (select.value) choosePhoto(rowId, select.value)
        else if (savedChoice) choosePhoto(rowId, '')
      }
      if (choices.length) {
        label.append(select)
        item.append(label)
      }
      const savedFile = reviewFiles.get(searchKey(issue.batch))?.find(({ id }) => id === savedChoice)
      if (savedFile) item.append(choiceNote(savedFile.label, rowId))
      item.append(photoPicker(issue.batch, rowId))
    }
    if (issue.rowId) item.append(' ', exclusionButton(issue))
    return item
  }))
}

$('previousIssues').onclick = () => { issuePage--; renderIssuePage() }
$('nextIssues').onclick = () => { issuePage++; renderIssuePage() }

function showIssues(issues) {
  currentIssues = issues
  issuePage = 0
  renderIssuePage()
  const report = issues.map(({ sheet, row, roll, name, batch, message, review }) =>
    ({ sheet, row, roll, name, batch, message, matchingFiles: review?.choices.map(({ label }) => label) }))
  for (const entry of logoReviewEntries) {
    if (entry.message) report.push({ company: entry.company, message: entry.message, students: entry.students,
      matchingFiles: logoReviewFiles.filter(({ id }) => entry.candidates.includes(id)).map(({ label }) => label) })
  }
  if (report.length) addDownload('report', JSON.stringify(report, null, 2), 'application/json')
}

function choiceNote(filename, rowId) {
  const note = document.createElement('p')
  note.textContent = 'Selected for the next build: ' + filename
  const clear = document.createElement('button')
  clear.type = 'button'
  clear.className = 'secondary'
  clear.textContent = 'Clear selection'
  clear.onclick = () => { if (!busy) choosePhoto(rowId, '') }
  note.append(' ', clear)
  return note
}

function reviewStatus(text) {
  const marker = document.createElement('strong')
  marker.className = 'review-status'
  marker.textContent = text
  return marker
}

function reviewHeading(name, location, badge, icon) {
  const heading = document.createElement('div')
  heading.className = 'review-heading'
  const tile = document.createElement('span')
  tile.className = 'tile'
  tile.dataset.icon = icon
  const identity = document.createElement('div')
  const title = document.createElement('h3')
  title.textContent = name
  const detail = document.createElement('small')
  detail.textContent = location
  identity.append(title, detail)
  heading.append(tile, identity, badge)
  return heading
}

function chooseLogo(groupId, id) {
  if (id) logoChoices.set(groupId, id)
  else logoChoices.delete(groupId)
  uncheckedLogoChoices.add(groupId)
  invalidateBuild('Logo choice updated. Select Check and build PDF to apply it.')
}

function affectedStudents(students) {
  const panel = document.createElement('details')
  const summary = document.createElement('summary')
  summary.textContent = 'Affected students'
  panel.append(summary)
  panel.addEventListener('toggle', () => {
    if (!panel.open) return
    const search = document.createElement('input')
    search.type = 'search'
    search.setAttribute('aria-label', 'Find an affected student')
    const list = document.createElement('ul')
    const count = document.createElement('p')
    const update = () => {
      const query = searchKey(search.value)
      const matches = students.filter(({ name }) => searchKey(name).includes(query))
      count.textContent = matches.length > 30 ? 'Showing 30 students. Search to narrow the list.' : ''
      list.replaceChildren(...matches.slice(0, 30).map((student) => {
        const item = document.createElement('li')
        item.append(student.name + ' · ' + student.sheet + ', row ' + student.row + ' ', exclusionButton(student))
        return item
      }))
    }
    search.oninput = update
    panel.append(search, count, list)
    update()
  }, { once: true })
  return panel
}

function renderLogoReview() {
  const entries = logoReviewEntries.map((entry) => ({
    ...entry, students: entry.students.filter((student) => !excludedStudents.has(student.rowId)),
  })).filter((entry) => !entry.message || entry.students.length)
  logoReviewPage = withinList(logoReviewPage, entries.length)
  const start = logoReviewPage * issuePageSize
  const end = Math.min(start + issuePageSize, entries.length)
  const blocked = entries.filter((entry) => entry.message && !uncheckedLogoChoices.has(entry.id)).length
  $('companyLogos').hidden = !entries.length
  reviewCount('companyLogos', entries.length)
  $('companyLogosCount').textContent = entries.length ? blocked + (blocked === 1 ? ' logo needs a choice' : ' logos need a choice')
    + ' · Showing ' + (start + 1) + '–' + end + ' of ' + entries.length : ''
  $('companyLogoNavigation').hidden = entries.length <= issuePageSize
  $('previousCompanyLogos').disabled = logoReviewPage === 0
  $('nextCompanyLogos').disabled = end >= entries.length
  $('companyLogoList').replaceChildren(...entries.slice(start, end).map((entry) => {
    const item = document.createElement('li')
    const waiting = uncheckedLogoChoices.has(entry.id)
    const choice = logoChoices.get(entry.id)
    const selectedFile = logoReviewFiles.find(({ id }) => id === choice)
    const required = entry.message && !waiting
    const automatic = !entry.message && !waiting && entry.method !== 'reviewed'
    item.classList.toggle('review-required', Boolean(required))
    item.classList.toggle('review-auto', automatic)
    const badge = reviewStatus(waiting ? 'Selection to recheck' : required ? 'Action required' : automatic ? 'Auto-selected' : 'Selected manually')
    const count = entry.message ? entry.students.length : entry.count
    let description = count + (count === 1 ? ' student' : ' students')
    if (entry.logo && !waiting) description += ' · ' + entry.logo
    if (automatic) description += ' · ' + entry.method
    if (waiting && selectedFile) description += ' · ' + selectedFile.label
    item.append(reviewHeading(entry.company, description, badge, 'building-2'))
    if (required) {
      const problem = document.createElement('p')
      problem.textContent = entry.message
      item.append(problem)
    }
    const suggestions = new Set(entry.candidates)
    const files = suggestions.size ? [
      ...logoReviewFiles.filter(({ id }) => suggestions.has(id)),
      ...logoReviewFiles.filter(({ id }) => !suggestions.has(id)),
    ] : logoReviewFiles
    item.append(assetPicker({
      files, selected: choice || (!entry.message ? entry.selectedId : undefined),
      title: entry.message ? 'Choose a logo from the folder' : 'Choose a different logo',
      searchLabel: 'Search logo filenames', fieldLabel: 'Logo file', noun: 'logo', onSelect: (id) => chooseLogo(entry.id, id),
    }))
    if (choice) {
      const clear = document.createElement('button')
      clear.type = 'button'
      clear.className = 'secondary'
      clear.textContent = 'Use automatic matching'
      clear.onclick = () => { if (!busy) chooseLogo(entry.id, '') }
      item.append(clear)
    }
    if (entry.students.length) item.append(affectedStudents(entry.students))
    return item
  }))
}

function showLogoReview(entries = [], files = []) {
  logoReviewEntries = entries
  logoReviewFiles = files
  logoReviewPage = 0
  renderLogoReview()
}

$('previousCompanyLogos').onclick = () => { logoReviewPage--; renderLogoReview() }
$('nextCompanyLogos').onclick = () => { logoReviewPage++; renderLogoReview() }

function renderMatchPage() {
  const matches = currentMatches.filter((match) => !excludedStudents.has(match.rowId))
  matchPage = withinList(matchPage, matches.length)
  const start = matchPage * issuePageSize
  const end = Math.min(start + issuePageSize, matches.length)
  $('photoMatches').hidden = !matches.length
  reviewCount('photoMatches', matches.length)
  $('photoMatchesCount').textContent = matches.length
    ? matches.length.toLocaleString() + (matches.length === 1 ? ' similar match' : ' similar matches')
      + ' · Showing ' + (start + 1) + '–' + end : ''
  $('photoMatchNavigation').hidden = matches.length <= issuePageSize
  $('previousPhotoMatches').disabled = matchPage === 0
  $('nextPhotoMatches').disabled = end >= matches.length
  $('photoMatchList').replaceChildren(...matches.slice(start, end).map((match) => {
    const item = document.createElement('li')
    const waitingForCheck = uncheckedPhotoChoices.has(match.rowId)
    item.classList.toggle('review-auto', !waitingForCheck)
    const location = 'Batch ' + match.batch + ' · ' + match.sheet + ', row ' + match.row + ' · PDF page ' + match.page
    item.append(reviewHeading(match.name, location, reviewStatus(waitingForCheck ? 'Selection to recheck' : 'Auto-selected'), 'user-round'))
    const details = document.createElement('dl')
    const values = [
      ['Auto-selected photo', match.photo],
      ['Confidence', match.confidence + '%'],
    ]
    for (const [label, value] of values) {
      const term = document.createElement('dt')
      const description = document.createElement('dd')
      term.textContent = label
      description.textContent = value
      details.append(term, description)
    }
    const reason = document.createElement('p')
    reason.textContent = match.message
    const preview = document.createElement('button')
    preview.dataset.icon = 'scan-eye'
    preview.type = 'button'
    preview.className = 'secondary match-preview-button'
    preview.textContent = 'Preview on template'
    preview.setAttribute('aria-label', 'Preview on template for ' + match.name + ', page ' + match.page)
    preview.setAttribute('aria-haspopup', 'dialog')
    preview.onclick = () => openMatchPreview(match)
    item.append(details, reason, preview)
    const savedFile = reviewFiles.get(searchKey(match.batch))?.find(({ id }) => id === photoChoices.get(match.rowId))
    if (savedFile) item.append(choiceNote(savedFile.label, match.rowId))
    item.append(photoPicker(match.batch, match.rowId, match.photoId))
    item.append(exclusionButton(match))
    return item
  }))
  updateMatchPreviewButtons()
}

function updateMatchPreviewButtons() {
  const ready = Boolean(finishedPdf || matchReviewId)
  const hint = $('photoMatchPreviewHint')
  hint.hidden = !currentMatches.length || (ready && !draftMatchReview)
  hint.replaceChildren()
  if (draftMatchReview) {
    const link = document.createElement('a')
    const logoOnly = !currentIssues.length && logoReviewEntries.some((entry) => entry.message)
    link.href = logoOnly ? '#companyLogos' : '#issues'
    link.textContent = logoOnly ? 'Company logo review' : 'Issues to resolve'
    hint.append('Auto-selected photos are ready to preview. To export the full PDF, check ', link, '.')
  } else {
    hint.textContent = busy ? 'Preparing template previews…' : 'Select Check and build PDF to refresh the previews.'
  }
  for (const button of $('photoMatchList').querySelectorAll('.match-preview-button')) button.disabled = busy || !ready
}

function clearMatchPreview() {
  matchPreview?.controller.abort()
  matchPreview = undefined
  $('photoMatchCanvas').replaceChildren()
  $('photoMatchCanvas').hidden = true
}

function closeMatchPreview() {
  clearMatchPreview()
  $('photoMatchDialog').close()
}

function openMatchPreview(match) {
  if (busy || (!finishedPdf && !matchReviewId) || $('photoMatchDialog').open) return
  const preview = { match, id: ++nextMatchRequest, controller: new AbortController() }
  matchPreview = preview
  $('photoMatchDialogTitle').textContent = match.name
  $('photoMatchDialogDetails').textContent = match.photo + ' · ' + match.confidence + '% name match · PDF page ' + match.page
  $('photoMatchDraft').hidden = !draftMatchReview
  $('photoMatchDraft').textContent = draftMatchReview ? 'Draft preview. The full PDF has blocking issues.' : ''
  $('photoMatchPreviewStatus').textContent = 'Rendering template preview…'
  $('photoMatchPreviewStatus').hidden = false
  $('photoMatchDialog').showModal()
  if (finishedPdf) {
    void showMatchPreview(preview, finishedPdf, match.page)
  } else {
    worker.postMessage({ action: 'previewMatch', reviewId: matchReviewId, page: match.page, requestId: preview.id })
  }
}

async function showMatchPreview(preview, source, page = 1, errorMessage, notices) {
  try {
    if (errorMessage) throw new Error(errorMessage)
    const { renderPlacementPreview } = await import('./cutout-preview.js')
    const canvas = await renderPlacementPreview(source, page, preview.controller.signal)
    if (matchPreview !== preview) return
    describePreviewCanvas(canvas, preview.match.name)
    $('photoMatchCanvas').replaceChildren(canvas)
    $('photoMatchCanvas').hidden = false
    $('photoMatchPreviewStatus').hidden = true
    if (notices?.length) $('photoMatchDraft').append(' ', notices.join(' '))
  } catch (error) {
    if (matchPreview !== preview) return
    $('photoMatchPreviewStatus').textContent = 'Could not show this preview. ' + error.message
  }
}

$('closePhotoMatchPreview').onclick = closeMatchPreview
$('photoMatchDialog').addEventListener('close', () => {
  if (!$('photoMatchDialog').open) clearMatchPreview()
})

function showPhotoMatches(matches = [], files = new Map(), reviewId, draft = false) {
  currentMatches = matches
  matchPage = 0
  reviewFiles = files
  matchReviewId = reviewId
  draftMatchReview = draft
  renderMatchPage()
}

$('previousPhotoMatches').onclick = () => { matchPage--; renderMatchPage() }
$('nextPhotoMatches').onclick = () => { matchPage++; renderMatchPage() }

function setupSources(batchNames) {
  batches = batchNames
  $('portraitSources').replaceChildren(...batches.map((batch) => sourceFields('Batch ' + batch)))
  $('logoSource').replaceChildren(sourceFields('Shared company logos', 'Clear filename variations match automatically. Use Company logo review to choose a different file.'))
}

const includedCount = () => studentCount - excludedStudents.size

function updateBuildButton() {
  $('generate').disabled = busy || !validWorkbook || includedCount() < 1
}

function setBusy(state) {
  busy = state
  for (const control of document.querySelectorAll('main input, main select, main [data-student-selection]')) control.disabled = state
  updateBuildButton()
  $('cancel').hidden = !state
  if (cutoutReview) updateCutoutControls()
  updateMatchPreviewButtons()
}

function clearCutoutReview() {
  cutoutReview = undefined
  $('cutoutReview').hidden = true
  $('cutoutStudent').replaceChildren()
  $('cutoutPreview').replaceChildren()
  updateMatchPreviewButtons()
}

function discardReview() {
  if (cutoutReview || matchReviewId) worker?.postMessage({ action: 'discardReview' })
  matchReviewId = undefined
  draftMatchReview = false
}

function discardGeneratedWork() {
  discardReview()
  clearCutoutReview()
  resetDownloads()
  showPhotoMatches()
  showLogoReview()
  showIssues([])
  $('jobStatus').textContent = ''
  present('setup')
}

function updateCutoutControls() {
  const { entries, index, preview, deciding } = cutoutReview
  const current = entries[index]
  const approved = entries.filter((entry) => entry.decision === 'approved').length
  const navigating = busy || preview === 'loading' || deciding
  $('cutoutCount').textContent = approved.toLocaleString() + ' of ' + entries.length.toLocaleString()
    + (entries.length === 1 ? ' new cutout approved' : ' new cutouts approved')
  $('cutoutBadge').textContent = { approved: 'Approved', replace: 'Needs replacement', pending: 'Pending' }[current.decision]
  $('cutoutBadge').dataset.state = current.decision
  $('cutoutProgress').max = entries.length
  $('cutoutProgress').value = approved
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
  $('excludeCutout').setAttribute('aria-label', 'Exclude ' + entry.studentName + ' from PDF')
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
  present('cutouts')
  $('cutoutReview').hidden = false
  updateMatchPreviewButtons()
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

function describePreviewCanvas(canvas, name) {
  canvas.setAttribute('role', 'img')
  canvas.setAttribute('aria-label', 'Placement template preview for ' + name)
}

async function showCutoutPreview(data) {
  const review = cutoutReview
  const entry = review?.entries[review.index]
  if (!entry || data.reviewId !== review.id || data.page !== entry.page) return
  try {
    if (data.type === 'cutoutPreviewError') throw new Error(data.message)
    const { renderPlacementPreview } = await import('./cutout-preview.js')
    const canvas = await renderPlacementPreview(data.pdf)
    if (cutoutReview !== review || review.entries[review.index] !== entry) return
    describePreviewCanvas(canvas, entry.studentName)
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
$('excludeCutout').onclick = () => {
  if (cutoutReview) setExclusion(cutoutReview.entries[cutoutReview.index], true)
}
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
    if (data.type === 'matchPreview' || data.type === 'matchPreviewError') {
      if (matchPreview?.id === data.requestId) void showMatchPreview(matchPreview, data.pdf, 1, data.message, data.notices)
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
    if (data.type === 'photoMatching') {
      showPhotoMatches(data.matches, data.reviewFiles, data.reviewId, data.draft)
      return
    }
    if (data.type === 'logoMatching') {
      showLogoReview(data.entries, data.files)
      return
    }
    setBusy(false)
    $('progress').hidden = true
    if (data.type === 'workbook') {
      studentCount = data.count
      validWorkbook = !data.issues.length
      updateBuildButton()
      renderExcludedStudents()
      $('matchConfidencePolicy').textContent = 'A single, unambiguous name match can be selected automatically at ' + data.minimumConfidence + '% or higher. Lower scores require a manual choice.'
      $('workbookStatus').textContent = data.count.toLocaleString() + (data.count === 1 ? ' student' : ' students')
        + ' · ' + data.batches.length + (data.batches.length === 1 ? ' batch' : ' batches')
        + (data.recognizedSheets.length ? ' · ' + data.recognizedSheets.join(', ') : '')
        + (data.ignoredSheets.length ? ' · Skipped sheets: ' + data.ignoredSheets.join(', ') : '')
      $('imported').hidden = !validWorkbook
      $('assets').hidden = !validWorkbook
      $('export').hidden = false
      setupSources(data.batches)
      showIssues(data.issues)
    } else if (data.type === 'issues') {
      $('jobStatus').textContent = 'Quality checks blocked this export.' + (data.logoIssues ? ' See Company logo review.' : '')
      showIssues(data.issues)
      showReview()
      updateMatchPreviewButtons()
    } else if (data.type === 'reviewCutouts') {
      $('jobStatus').textContent = 'Review the new cutouts before exporting.'
      reviewCutouts(data)
    } else if (data.type === 'finished') {
      matchReviewId = undefined
      clearCutoutReview()
      const excludedCount = data.manifest.excludedStudents.length
      $('jobStatus').textContent = data.manifest.pages.length.toLocaleString()
        + (data.manifest.pages.length === 1 ? ' page passed the quality checks.' : ' pages passed the quality checks.')
        + (excludedCount ? ' ' + excludedCount.toLocaleString() + (excludedCount === 1 ? ' student excluded.' : ' students excluded.') : '')
        + (currentMatches.length ? ' Review the similar photo names below.' : '')
      present('ready')
      finishedPdf = addDownload('pdf', data.pdf, 'application/pdf')
      finishedManifest = addDownload('manifest', JSON.stringify(data.manifest, null, 2), 'application/json')
      describeFiles(data.manifest, finishedPdf)
      $('shareProof').hidden = !import.meta.env.VITE_SUPABASE_URL || !import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
      updateMatchPreviewButtons()
    } else if (data.type === 'fatal') {
      present('setup')
      $('jobStatus').textContent = data.message
      $('export').hidden = false
    }
  }
  active.onerror = (event) => {
    if (active !== worker) return
    matchReviewId = undefined
    draftMatchReview = false
    closeMatchPreview()
    clearCutoutReview()
    setBusy(false)
    $('export').hidden = false
    $('progress').hidden = true
    present('setup')
    $('jobStatus').textContent = event.message || 'The browser worker stopped. Re-import the workbook.'
  }
  return active
}

$('shareProof').onclick = async () => {
  const source = { pdf: finishedPdf, manifest: finishedManifest, workbook: $('workbook').files[0] }
  if (!source.pdf || !source.manifest || !source.workbook) return
  const { startWorkspace } = await import('./review/workspace.js')
  startWorkspace(source)
}

if (import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY) {
  $('proofLink').href = '?proofreading=1'
  $('proofLink').hidden = false
}

function importWorkbook(keepExclusions = false) {
  const file = $('workbook').files[0]
  if (!file || busy) return
  worker?.terminate()
  worker = makeWorker()
  photoChoices.clear()
  uncheckedPhotoChoices.clear()
  logoChoices.clear()
  uncheckedLogoChoices.clear()
  if (!keepExclusions) excludedStudents.clear()
  renderExcludedStudents()
  clearCutoutReview()
  resetDownloads()
  showPhotoMatches()
  showLogoReview()
  showIssues([])
  validWorkbook = false
  $('assets').hidden = true
  $('export').hidden = false
  $('jobStatus').textContent = ''
  present('setup')
  $('imported').hidden = true
  $('workbookRow').classList.add('selected')
  $('fileName').textContent = file.name
  $('buildFile').textContent = file.name
  $('workbookStatus').textContent = 'Reading ' + file.name + '…'
  setBusy(true)
  worker.postMessage({ action: 'import', file, defaultBatch: $('defaultBatch').value })
}

$('workbook').onchange = () => importWorkbook()
$('defaultBatch').onchange = () => importWorkbook()
$('portraitSources').addEventListener('change', () => {
  photoChoices.clear()
  uncheckedPhotoChoices.clear()
  discardGeneratedWork()
})
$('logoSource').addEventListener('change', () => {
  logoChoices.clear()
  uncheckedLogoChoices.clear()
  discardGeneratedWork()
})
$('cutoff').oninput = discardGeneratedWork

function sourceFrom(container) {
  return {
    files: [...container.querySelector('input[type=file]').files],
    link: container.querySelector('input[type=url]').value.trim(),
  }
}

$('generate').onclick = () => {
  if (!validWorkbook || busy || includedCount() < 1) return
  uncheckedPhotoChoices.clear()
  uncheckedLogoChoices.clear()
  clearCutoutReview()
  resetDownloads()
  showPhotoMatches()
  showLogoReview()
  showIssues([])
  setBusy(true)
  present('progress')
  $('jobStatus').textContent = 'Preparing ' + includedCount().toLocaleString() + ' students…'
  worker.postMessage({
    action: 'generate', date: $('cutoff').value.trim(), photoChoices, logoChoices, excludedRowIds: [...excludedStudents.keys()],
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
  importWorkbook(true)
}
