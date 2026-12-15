import { read, utils } from 'xlsx'
import { PDFDocument, PDFHexString, PDFName, StandardFonts, rgb } from 'pdf-lib'
import { parseWorkbook, worksheetContentRange } from '../workbook.js'
import { sha256 } from '../sha256.js'

let book
let sheetRanges

function verifyWorkbookSize(bytes) {
  const zip = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return
  let end = bytes.length - 22
  while (end >= Math.max(0, bytes.length - 65557) && zip.getUint32(end, true) !== 0x06054b50) end--
  if (end < Math.max(0, bytes.length - 65557)) throw new Error('The workbook archive is incomplete.')
  const members = zip.getUint16(end + 10, true)
  let offset = zip.getUint32(end + 16, true)
  let expanded = 0
  for (let index = 0; index < members; index++) {
    if (offset + 46 > end || zip.getUint32(offset, true) !== 0x02014b50) throw new Error('Invalid workbook archive directory.')
    expanded += zip.getUint32(offset + 24, true)
    if (expanded > 128 * 1024 ** 2) throw new Error('This workbook expands beyond the review workspace limit.')
    offset += 46 + zip.getUint16(offset + 28, true) + zip.getUint16(offset + 30, true) + zip.getUint16(offset + 32, true)
  }
}

function workbookExtension(type, bytes) {
  if (['xlsx', 'xlsb', 'ods', 'fods'].includes(type)) return type
  const compoundFile = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
    .every((byte, index) => bytes[index] === byte)
  const rawBiff = bytes[0] === 0x09 && bytes[1] <= 0x08
  return compoundFile || rawBiff || type === 'xlml' || type === 'html' ? 'xls' : 'csv'
}

function importWorkbook(bytes) {
  verifyWorkbookSize(bytes)
  const workbook = read(bytes, { type: 'array', cellFormula: true, cellStyles: true })
  const ranges = workbook.SheetNames.map((name, index) => {
    const range = worksheetContentRange(workbook.Sheets[name])
    return {
      name, hidden: Boolean(workbook.Workbook?.Sheets?.[index]?.Hidden),
      rows: range ? range.e.r + 1 : 0, columns: range ? range.e.c + 1 : 0,
    }
  })
  if (!ranges.length || ranges.length > 128 || ranges.some(({ rows, columns }) => rows > 100000 || columns > 2048)) {
    throw new Error('A sheet cannot be shown in full within the pilot workbook limits.')
  }
  book = workbook
  sheetRanges = ranges
  return { sheets: ranges, extension: workbookExtension(workbook.bookType, bytes) }
}

function worksheetWindow(index, row, column) {
  const range = sheetRanges[index]
  const sheet = book.Sheets[range.name]
  const columns = Array.from({ length: Math.max(0, Math.min(range.columns - column, 12)) }, (_, i) => utils.encode_col(i + column))
  const rows = Array.from({ length: Math.max(0, Math.min(range.rows - row, 35)) }, (_, i) =>
    columns.map((label) => {
      const cell = sheet?.[label + (row + i + 1)]
      return cell ? { value: cell.w ?? utils.format_cell(cell), formula: cell.f } : null
    }))
  return { rows, columns }
}

function drawMark(page, note, font, number) {
  const { width, height } = page.getSize()
  const points = note.points.map(([x, y]) => ({ x: x * width, y: (1 - y) * height }))
  const color = rgb(.75, .16, .07)
  const start = points[0]
  const end = points.at(-1)
  if (note.mark === 'ink') {
    for (let i = 1; i < points.length; i++) page.drawLine({ start: points[i - 1], end: points[i], color, thickness: 1.75 })
  } else if (note.mark !== 'pin') {
    const options = { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) }
    page.drawRectangle(note.mark === 'highlight' ? { ...options, color: rgb(1, .73, .17), opacity: .26 }
      : { ...options, borderColor: color, borderWidth: 1.6 })
  }
  const x = Math.max(10, Math.min(width - 10, start.x))
  const y = Math.max(10, Math.min(height - 10, start.y))
  page.drawCircle({ x, y, size: 8, color })
  const label = String(number)
  page.drawText(label, { x: x - font.widthOfTextAtSize(label, 7) / 2, y: y - 2.4, size: 7, font, color: rgb(1, 1, 1) })
  const context = page.doc.context
  page.node.addAnnot(context.register(context.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [x - 6, y - 6, x + 6, y + 6],
    Contents: PDFHexString.fromText(note.message), T: PDFHexString.fromText(note.author), Name: PDFName.of('Comment'),
  })))
}

async function appendIssueList(document, notes) {
  const canvas = new OffscreenCanvas(1190, 1684)
  const ctx = canvas.getContext('2d')
  let y
  const startPage = () => {
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#073f56'
    ctx.font = 'bold 44px sans-serif'
    ctx.fillText('Proofreading issues', 85, 110)
    ctx.fillStyle = '#142632'
    ctx.font = '29px sans-serif'
    y = 178
  }
  const finishPage = async () => {
    const jpg = await canvas.convertToBlob({ type: 'image/jpeg', quality: .9 })
    const image = await document.embedJpg(await jpg.arrayBuffer())
    const page = document.addPage([595, 842])
    page.drawImage(image, { x: 0, y: 0, width: 595, height: 842 })
  }
  startPage()
  for (const [index, note] of notes.entries()) {
    const words = Array.from((index + 1 + '.  Page ' + note.page + (note.priorProof ? ' (earlier proof)' : '') +
      ' · ' + note.author + ' · ' + note.message).matchAll(/\S+|\n/g), ([word]) => word)
    let line = ''
    for (const word of words) {
      if (word === '\n' || (line && ctx.measureText(line + ' ' + word).width > 1000)) {
        if (y >= 1570) { await finishPage(); startPage() }
        ctx.fillText(line, 85, y, 1000)
        y += 40
        line = ''
      }
      if (word !== '\n') line = line ? line + ' ' + word : word
    }
    if (y >= 1570) { await finishPage(); startPage() }
    ctx.fillText(line, 85, y, 1000)
    y += 63
  }
  await finishPage()
}

async function markedPdf(pdf, notes) {
  const document = await PDFDocument.load(pdf)
  const font = await document.embedFont(StandardFonts.HelveticaBold)
  notes.forEach((note, index) => {
    if (!note.priorProof) drawMark(document.getPage(note.page - 1), note, font, index + 1)
  })
  if (notes.length) await appendIssueList(document, notes)
  return document.save()
}

self.onmessage = async ({ data: { id, action, args } }) => {
  try {
    let value
    if (action === 'workbook') value = importWorkbook(args.bytes)
    if (action === 'cells') value = worksheetWindow(args.sheet, args.row, args.column)
    if (action === 'page_count') value = (await PDFDocument.load(args.pdf)).getPageCount()
    if (action === 'marked') value = await markedPdf(args.pdf, args.notes)
    if (action === 'prepare_image') {
      const { prepareProofImage } = await import('../render.js')
      value = await prepareProofImage(args.file, args.kind)
    }
    if (action === 'clean') {
      if (await sha256(args.workbook) !== args.manifest.workbookSha256) throw new Error('The original workbook checksum differs.')
      const { rows } = parseWorkbook(args.workbook, args.manifest.pages[0]?.batch)
      const { redrawProofPages } = await import('../render.js')
      value = await redrawProofPages(args.pdf, args.manifest, rows, args.edits, args.assets)
      value.manifest.pdfSha256 = await sha256(value.pdf)
    }
    const bytes = value instanceof Uint8Array ? value : value?.pdf
    self.postMessage({ id, value }, bytes ? [bytes.buffer] : [])
  } catch (error) {
    self.postMessage({ id, error: error.message })
  }
}
