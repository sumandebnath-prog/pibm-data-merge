import { parseWorkbook, key, studentRowId } from './workbook.js'
import { listDriveFolder } from './drive.js'
import { companyLogoReview, planCompanyLogos } from './logo-matching.js'
import { MINIMUM_AUTOMATIC_CONFIDENCE, planPortraits } from './portrait-matching.js'
import { preparePlacementPdf, previewMatchedPlacement, previewPlacementPage, savePlacementPdf } from './render.js'
import { sha256 } from './sha256.js'

let workbook
let workbookHash
let pendingReview
let nextReviewId = 0
const progress = (done, total, status) => self.postMessage({ type: 'progress', done, total, status })

async function sendFinishedPdf(job) {
  const result = await savePlacementPdf(job, progress)
  self.postMessage({ type: 'finished', ...result }, [result.pdf.buffer])
}

function queuePreview(review, render) {
  // Copying a page flushes assets in the shared PDF document, so serialize previews and export.
  const preview = (review.previewQueue ?? Promise.resolve()).then(() => {
    if (pendingReview === review) return render()
  })
  review.previewQueue = preview.then(() => {}, () => {})
  return preview
}

async function handleCutoutReview(data) {
  const review = pendingReview
  if (!review?.cutouts || data.reviewId !== review.id) return
  if (data.action === 'exportCutouts') {
    if ([...review.cutouts.values()].some((entry) => entry.decision !== 'approved')) {
      throw new Error('Review and approve each new cutout before exporting.')
    }
    for (const entry of review.cutouts.values()) review.manifest.pages[entry.page - 1].cutoutReview = 'approved'
    await review.previewQueue
    if (pendingReview !== review) return
    await sendFinishedPdf(review)
    pendingReview = undefined
    return
  }

  const entry = review.cutouts.get(data.page)
  if (!entry) return
  if (data.action === 'previewCutout') {
    try {
      const pdf = await queuePreview(review, () => previewPlacementPage(review.document, entry.page))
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

async function handleMatchPreview({ reviewId, page, requestId }) {
  const review = pendingReview
  if (review?.id !== reviewId || !review.matchPages.has(page)) return
  review.latestMatchRequest = requestId
  const current = () => pendingReview === review && review.latestMatchRequest === requestId
  try {
    const result = await queuePreview(review, async () => {
      if (!current()) return
      if (review.draft) {
        const selected = review.matchPages.get(page)
        return previewMatchedPlacement({ ...selected, date: review.date })
      }
      return { pdf: await previewPlacementPage(review.document, page) }
    })
    if (current() && result) self.postMessage({ type: 'matchPreview', requestId, ...result }, [result.pdf.buffer])
  } catch (error) {
    if (current()) self.postMessage({ type: 'matchPreviewError', requestId, message: error.message })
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
    if (data.action === 'discardReview') {
      pendingReview = undefined
      return
    }
    if (['previewCutout', 'decideCutout', 'exportCutouts'].includes(data.action)) {
      await handleCutoutReview(data)
      return
    }
    if (data.action === 'previewMatch') {
      await handleMatchPreview(data)
      return
    }
    pendingReview = undefined
    if (data.action === 'import') {
      workbook = null
      const bytes = await data.file.arrayBuffer()
      workbook = parseWorkbook(bytes, data.defaultBatch)
      workbookHash = await sha256(bytes)
      const { rows, ...summary } = workbook
      self.postMessage({ type: 'workbook', ...summary, count: rows.length, minimumConfidence: MINIMUM_AUTOMATIC_CONFIDENCE })
      return
    }
    if (data.action !== 'generate' || !workbook || workbook.issues.length) throw new Error('Import a workbook that passes validation first.')
    if (!data.date) throw new Error('Enter the results cutoff label.')
    const excludedIds = new Set(data.excludedRowIds)
    const rows = [], excludedStudents = []
    for (const row of workbook.rows) {
      if (excludedIds.has(studentRowId(row))) {
        excludedStudents.push({ sheet: row.sheet, row: row.row, batch: row.batch, studentName: row.name, studentId: row.roll || null })
      } else {
        rows.push(row)
      }
    }
    if (excludedStudents.length !== excludedIds.size) throw new Error('An excluded row no longer belongs to this workbook. Re-import the workbook and review the rows.')
    if (!rows.length) throw new Error('Restore at least one student to build a PDF.')
    const includedBatches = new Set(rows.map(({ batch }) => key(batch)))
    progress(0, rows.length, 'Indexing asset folders')
    const sources = []
    for (const batch of workbook.batches) {
      if (!includedBatches.has(key(batch))) continue
      const descriptor = data.sources.find((source) => key(source.batch) === key(batch))
      if (!descriptor) throw new Error('Missing portrait source for batch ' + batch + '.')
      sources.push({ batch, assets: await loadSource(descriptor) })
    }
    const logoAssets = await loadSource(data.logos)
    const { matches, reviewFiles, portraits, issues } = planPortraits(rows, sources, data.photoChoices, workbook.rows)
    const logoPlan = planCompanyLogos(rows, logoAssets, data.logoChoices)
    const hasMissingLogos = [...logoPlan.groups.values()].some((group) => group.message)
    const date = data.date
    const result = issues.length || hasMissingLogos ? { issues } : await preparePlacementPdf({
      rows, portraits, logos: logoPlan.byRow, date, workbookHash,
    }, progress)
    const logoReview = companyLogoReview(logoPlan, result.logoErrors)
    self.postMessage({ type: 'logoMatching', ...logoReview })
    const matchPages = new Map(matches.map((match) => {
      const row = rows[match.page - 1]
      const selected = logoPlan.byRow.get(row)
      const error = result.logoErrors?.get(selected.asset)
      const logoSelection = error ? { message: error } : selected
      return [match.page, { row, portrait: portraits.get(row).portrait, logoSelection }]
    }))
    if (result.issues) {
      if (matches.length) pendingReview = { id: ++nextReviewId, draft: true, matchPages, date }
      self.postMessage({ type: 'photoMatching', matches, reviewFiles, reviewId: pendingReview?.id, draft: true })
      self.postMessage({ type: 'issues', issues: result.issues, logoIssues: logoReview.entries.some((entry) => entry.message) })
      return
    }
    result.manifest.workbookStudentCount = workbook.rows.length
    result.manifest.excludedStudents = excludedStudents
    const entries = result.manifest.pages
      .filter((page) => page.portraitBackground === 'removed')
      .map(({ page, studentName, sheet, row, batch, studentId, portrait }) => ({
        page, studentName, sheet, row, batch, roll: studentId, portrait,
        rowId: studentRowId({ sheet, row }), decision: 'pending',
      }))
    if (entries.length) {
      pendingReview = {
        ...result, id: ++nextReviewId,
        cutouts: new Map(entries.map((entry) => [entry.page, entry])),
        matchPages,
      }
      self.postMessage({ type: 'photoMatching', matches, reviewFiles, reviewId: pendingReview.id })
      self.postMessage({ type: 'reviewCutouts', reviewId: pendingReview.id, entries })
    } else {
      self.postMessage({ type: 'photoMatching', matches, reviewFiles })
      await sendFinishedPdf(result)
    }
  } catch (error) {
    self.postMessage({ type: 'fatal', message: error.message })
  }
}
