import { GlobalWorkerOptions, PDFDataRangeTransport, getDocument } from 'pdfjs-dist/build/pdf.mjs'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

GlobalWorkerOptions.workerSrc = pdfWorkerUrl

export async function renderPlacementPreview(source, pageNumber = 1, signal) {
  signal?.throwIfAborted()
  const range = source instanceof Blob ? new BlobPdfRanges(source) : source instanceof PDFDataRangeTransport ? source : undefined
  const options = range ? { range, disableStream: true, disableAutoFetch: true } : { data: source }
  const task = getDocument({ ...options, isEvalSupported: false })
  let render
  let cleanup
  let readError
  const destroy = () => {
    cleanup ??= task.destroy()
    return cleanup
  }
  const cancel = () => {
    render?.cancel()
    void destroy().catch(() => {})
  }
  if (range) range.onReadError = (error) => {
    readError = error
    cancel()
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    const document = await task.promise
    const page = await document.getPage(pageNumber)
    signal?.throwIfAborted()
    const viewport = page.getViewport({ scale: 1.4 })
    const canvas = window.document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    render = page.render({ canvas, viewport })
    await render.promise
    return canvas
  } catch (error) {
    throw readError ?? error
  } finally {
    signal?.removeEventListener('abort', cancel)
    await destroy()
  }
}

export function renderRangedPlacementPreview(length, reader, pageNumber, signal) {
  const range = new PDFDataRangeTransport(length, null, true)
  let active = true
  range.requestDataRange = (begin, end) => {
    reader(begin, end).then((bytes) => {
      if (active) range.onDataRange(begin, bytes)
    }, (error) => {
      if (active) range.onReadError(error)
    })
  }
  range.abort = () => { active = false }
  return renderPlacementPreview(range, pageNumber, signal)
}

class BlobPdfRanges extends PDFDataRangeTransport {
  constructor(blob) {
    super(blob.size, null, true)
    this.blob = blob
  }

  requestDataRange(begin, end) {
    if (!this.blob) return
    this.blob.slice(begin, end).arrayBuffer().then((buffer) => {
      if (this.blob) this.onDataRange(begin, new Uint8Array(buffer))
    }, (error) => { if (this.blob) this.onReadError(error) })
  }

  abort() {
    this.blob = undefined
  }
}
