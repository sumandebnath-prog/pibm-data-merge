import { parseWorkbook, key } from './workbook.js'
import { listDriveFolder } from './drive.js'
import { generatePlacementPdf, sha256 } from './render.js'

let workbook
let workbookHash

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
    self.postMessage({ type: 'progress', done: 0, total: workbook.rows.length, status: 'Indexing asset folders' })
    const sources = []
    for (const batch of workbook.batches) {
      const descriptor = data.sources.find((source) => key(source.batch) === key(batch))
      if (!descriptor) throw new Error('Missing portrait source for batch ' + batch + '.')
      sources.push({ batch, assets: await loadSource(descriptor) })
    }
    const logoAssets = await loadSource(data.logos)
    const result = await generatePlacementPdf({
      rows: workbook.rows, sources, logoAssets, date: data.date, workbookHash, photoChoices: data.photoChoices,
    }, (done, total, status) => self.postMessage({ type: 'progress', done, total, status }))
    if (result.issues) self.postMessage({ type: 'issues', issues: result.issues })
    else self.postMessage({ type: 'finished', ...result }, [result.pdf.buffer])
  } catch (error) {
    self.postMessage({ type: 'fatal', message: error.message })
  }
}
