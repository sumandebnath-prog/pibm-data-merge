import { parseWorkbook, key } from './workbook.js'
import { listDriveFolder } from './drive.js'
import { preparePlacementPdf, previewPlacementPage, savePlacementPdf, sha256 } from './render.js'

let workbook
let workbookHash
let pendingReview
let nextReviewId = 0
const progress = (done, total, status) => self.postMessage({ type: 'progress', done, total, status })

async function sendFinishedPdf(job) {
  const result = await savePlacementPdf(job, progress)
  self.postMessage({ type: 'finished', ...result }, [result.pdf.buffer])
}

async function handleCutoutReview(data) {
  const review = pendingReview
  if (!review || data.reviewId !== review.id) return
  if (data.action === 'exportCutouts') {
    if ([...review.cutouts.values()].some((entry) => entry.decision !== 'approved')) {
      throw new Error('Review and approve each new cutout before exporting.')
    }
    for (const entry of review.cutouts.values()) review.manifest.pages[entry.page - 1].cutoutReview = 'approved'
    await sendFinishedPdf(review)
    pendingReview = undefined
    return
  }

  const entry = review.cutouts.get(data.page)
  if (!entry) return
  if (data.action === 'previewCutout') {
    try {
      const pdf = await previewPlacementPage(review.document, entry.page)
      if (pendingReview !== review) return
      entry.previewed = true
      self.postMessage({ type: 'cutoutPreview', reviewId: review.id, page: entry.page, pdf }, [pdf.buffer])
    } catch (error) {
      if (pendingReview === review) {
        self.postMessage({ type: 'cutoutPreviewError', reviewId: review.id, page: entry.page, message: error.message })
      }
    }
  } else if (entry.previewed && ['approved', 'replace', 'pending'].includes(data.decision)) {
    entry.decision = data.decision
    self.postMessage({ type: 'cutoutDecision', reviewId: review.id, page: entry.page, decision: entry.decision })
  }
}

async function loadSource(source) {
  if (source.link && source.files.length) throw new Error('Choose a local folder or a Drive link for each source.')
  if (source.link) return listDriveFolder(source.link)
  return source.files.map((file) => ({
    source: 'local', name: file.name, file,
    path: file.webkitRelativePath.split('/').slice(1).join('/') || file.name,
  }))
}

self.onmessage = async ({ data }) => {
  try {
    if (data.action === 'discardCutouts') {
      pendingReview = undefined
      return
    }
    if (['previewCutout', 'decideCutout', 'exportCutouts'].includes(data.action)) {
      await handleCutoutReview(data)
      return
    }
    pendingReview = undefined
    if (data.action === 'import') {
      workbook = null
      const bytes = await data.file.arrayBuffer()
      workbook = parseWorkbook(bytes, data.defaultBatch)
      workbookHash = await sha256(bytes)
      const { rows, ...summary } = workbook
      self.postMessage({ type: 'workbook', ...summary, count: rows.length })
      return
    }
    if (data.action !== 'generate' || !workbook || workbook.issues.length) throw new Error('Import a workbook that passes validation first.')
    if (!data.date) throw new Error('Enter the results cutoff label.')
    progress(0, workbook.rows.length, 'Indexing asset folders')
    const sources = []
    for (const batch of workbook.batches) {
      const descriptor = data.sources.find((source) => key(source.batch) === key(batch))
      if (!descriptor) throw new Error('Missing portrait source for batch ' + batch + '.')
      sources.push({ batch, assets: await loadSource(descriptor) })
    }
    const logoAssets = await loadSource(data.logos)
    const result = await preparePlacementPdf({
      rows: workbook.rows, sources, logoAssets, date: data.date, workbookHash, photoChoices: data.photoChoices,
    }, progress)
    const { matches, reviewFiles } = result
    self.postMessage({ type: 'photoMatching', matches, reviewFiles })
    if (result.issues) {
      self.postMessage({ type: 'issues', issues: result.issues })
      return
    }
    const entries = result.manifest.pages
      .filter((page) => page.portraitBackground === 'removed')
      .map(({ page, studentName, batch, portrait }) => ({ page, studentName, batch, portrait, decision: 'pending' }))
    if (entries.length) {
      pendingReview = { ...result, id: ++nextReviewId, cutouts: new Map(entries.map((entry) => [entry.page, entry])) }
      self.postMessage({ type: 'reviewCutouts', reviewId: pendingReview.id, entries })
    } else {
      await sendFinishedPdf(result)
    }
  } catch (error) {
    self.postMessage({ type: 'fatal', message: error.message })
  }
}
