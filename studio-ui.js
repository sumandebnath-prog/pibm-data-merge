// Presentation only. The builder and worker own files, eligibility and results.
const byId = (id) => document.getElementById(id)

export function templateExample() {
  const preview = byId('previewTemplate').content.firstElementChild.cloneNode(true)
  const pages = preview.querySelectorAll('.paper img')
  const options = preview.querySelectorAll('.switch button')
  options.forEach((button, index) => {
    button.onclick = () => {
      pages.forEach((page, i) => {
        page.hidden = i !== index
        options[i].setAttribute('aria-pressed', String(i === index))
      })
    }
  })
  preview.querySelector('.expand').onclick = () => {
    const dialog = byId('exampleDialog')
    const page = preview.querySelector('.paper img:not([hidden])')
    byId('exampleTitle').textContent = page.alt
    dialog.querySelector('.cutout-preview').replaceChildren(page.cloneNode())
    dialog.showModal()
  }
  return preview
}

const views = {
  setup: [
    'Create placement PDF',
    'Set up your workbook and images, then check the results before export.',
    0,
  ],
  progress: [
    'Checking your files',
    'Studio checks the workbook, portraits and company logos before export.',
    1,
  ],
  review: ['Quality check', 'Resolve flagged matches and check your selections before export.', 1],
  cutouts: ['Review new cutouts', 'Check the portrait edges and framing on the template.', 1],
  ready: ['Your PDF is ready', 'Save the PDF and its page manifest together.', 2],
}

export function present(view) {
  const builder = byId('builder')
  const [title, description, current] = views[view]
  builder.dataset.view = view
  byId('viewTitle').textContent = title
  byId('viewDescription').textContent = description
  byId('exportTitle').textContent =
    view === 'ready' ? 'Export files' : view === 'progress' ? 'Building PDF' : 'Build summary'
  Array.from(byId('steps').children).forEach((item, index) => {
    item.classList.toggle('done', index < current)
    if (index === current) item.setAttribute('aria-current', 'step')
    else item.removeAttribute('aria-current')
  })
}

export function describeFiles(manifest, pdf) {
  const pages = manifest.pages.length.toLocaleString()
  const plural = manifest.pages.length === 1 ? '' : 's'
  byId('pdfDetails').textContent =
    pages + ' A4 page' + plural + ' · ' + (pdf.size / 1048576).toFixed(2) + ' MiB'
  byId('manifestDetails').textContent =
    pages + ' page record' + plural + ' · ' + manifest.excludedStudents.length.toLocaleString() + ' excluded'
}

function activateSection(id) {
  for (const button of byId('reviews').querySelectorAll('[aria-controls]')) {
    const panel = byId(button.getAttribute('aria-controls'))
    button.setAttribute('aria-pressed', String(panel.id === id))
    panel.classList.toggle('inactive', panel.id !== id)
  }
}

export function reviewCount(id, count) {
  const reviews = byId('reviews')
  const tab = reviews.querySelector('[aria-controls="' + id + '"]')
  tab.hidden = byId(id).hidden
  tab.firstElementChild.textContent = count.toLocaleString()
  const first = reviews.querySelector('button[aria-controls]:not([hidden])')
  reviews.hidden = !first
  if (first && !reviews.querySelector('button[aria-pressed="true"]:not([hidden])')) {
    activateSection(first.getAttribute('aria-controls'))
  }
}

export function initBuilder() {
  byId('templateSlot').append(templateExample())
  const cutoutStage = byId('cutoutPreview').parentElement
  const expand = byId('expandCutout')
  expand.hidden = !document.fullscreenEnabled
  expand.onclick = () => {
    if (document.fullscreenElement === cutoutStage) document.exitFullscreen()
    else cutoutStage.requestFullscreen().catch(() => expand.focus())
  }
  cutoutStage.addEventListener('fullscreenchange', () => {
    const full = document.fullscreenElement === cutoutStage
    expand.setAttribute('aria-label', full ? 'Exit full screen' : 'Expand cutout preview')
    expand.dataset.icon = full ? 'x' : 'expand'
  })
  byId('backToSetup').onclick = () => {
    present('setup')
    byId('builder').scrollIntoView({ block: 'start' })
  }
  for (const tab of byId('reviews').querySelectorAll('[aria-controls]')) {
    tab.onclick = () => activateSection(tab.getAttribute('aria-controls'))
  }
  byId('photoMatchPreviewHint').addEventListener('click', (event) => {
    const link = event.target.closest('a')
    if (link && !byId(link.hash.slice(1)).hidden) activateSection(link.hash.slice(1))
  })
}

export function showReview() {
  const first = byId('reviews').querySelector('button[aria-controls]:not([hidden])')
  if (first) activateSection(first.getAttribute('aria-controls'))
  present(first ? 'review' : 'setup')
}

export function sourceFields(name, description) {
  const section = document.createElement('details')
  section.className = 'source'
  section.innerHTML = `
    <summary>
      <span class="tile"></span>
      <span class="file-copy"><strong></strong><small></small></span>
      <span class="compact-button"><span></span><i data-icon="chevron-down"></i></span>
      <i class="source-state"></i>
    </summary>
    <div class="source-options">
      <label>Local folder<input type="file" webkitdirectory multiple></label>
      <label>Public Google Drive folder link<input type="url" placeholder="https://drive.google.com/drive/folders/…"></label>
      <p>Use one local folder or a publicly viewable Google Drive folder.</p>
    </div>`
  const logo = Boolean(description)
  section.querySelector('.tile').dataset.icon = logo ? 'building-2' : 'images'
  section.querySelector('strong').textContent = logo ? 'Company logos' : 'Student portraits'
  section.querySelector('small').textContent = logo ? 'Shared across batches' : name
  section.querySelector('p').textContent +=
    ' ' + (description || 'Full names are checked first. Roll numbers are optional.')
  const file = section.querySelector('input[type=file]')
  const link = section.querySelector('input[type=url]')
  const label = section.querySelector('.compact-button span')
  const indicator = section.querySelector('.source-state')
  function describeSource() {
    const local = file.files.length > 0
    const drive = Boolean(link.value.trim())
    label.textContent =
      local && drive ? 'Choose one' : local ? 'Local folder' : drive ? 'Google Drive' : 'Select source'
    label.className = drive && !local ? 'drive' : ''
    label.dataset.icon = local ? 'folder' : drive ? '' : 'plus'
    indicator.dataset.icon = local && drive ? 'circle-alert' : local || drive ? 'circle-check' : ''
  }
  file.addEventListener('change', describeSource)
  link.addEventListener('input', describeSource)
  describeSource()
  return section
}
