import { read, utils } from 'xlsx'

export const MAX_STUDENTS = 5000
const fields = {
  roll: ['rollno', 'rollnumber', 'uid', 'uidno', 'studentid'],
  name: ['name', 'studentname', 'studentfullname', 'fullname'],
  batch: ['batch', 'batchyear', 'placementbatch', 'academicbatch', 'studentbatch', 'cohort'],
  company: ['company', 'companyname', 'finalplacementcompany'],
  role: ['profile', 'role', 'designation'],
  sector: ['sector', 'industry'],
  package: ['package', 'packagelpa', 'ctc', 'ctclpa'],
  course: ['course', 'program', 'programme'],
  specialization: ['specialization', 'specialziation', 'specialisation'],
  city: ['nativecity', 'city'],
  state: ['nativestate', 'state'],
  college: ['gradcollege', 'graduationcollege', 'college'],
  photoFile: ['photofile', 'studentphotofile'],
  logoFile: ['logofile', 'companylogofile'],
}
const required = ['name', 'company', 'role', 'sector', 'package', 'course', 'specialization', 'city', 'college']
export const clean = (value) => String(value ?? '').trim()
export const key = (value) => clean(value).normalize('NFKC').toLowerCase()
export const studentNameKey = (value) => key(value).replace(/[\s_]+/gu, ' ').trim()
export const studentRowId = ({ sheet, row }) => JSON.stringify([sheet, row])
export const displayText = (value) => clean(value).replace(/\s+/gu, ' ')

export function worksheetContentRange(sheet) {
  if (!sheet) return undefined
  let range
  for (const address of Object.keys(sheet)) {
    if (address.startsWith('!')) continue
    const cell = sheet[address]
    if (!cell?.f && !clean(cell?.v)) continue
    const { r, c } = utils.decode_cell(address)
    if (!range) range = { s: { r, c }, e: { r, c } }
    else {
      range.s.r = Math.min(range.s.r, r)
      range.s.c = Math.min(range.s.c, c)
      range.e.r = Math.max(range.e.r, r)
      range.e.c = Math.max(range.e.c, c)
    }
  }
  return range
}

function batchRange(value) {
  const match = clean(value).match(/^(?:(?:batch|cohort)\s*[:#-]?\s*)?(\d{4}|\d{2})\s*[-—–/]\s*(\d{4}|\d{2})$/i)
  if (!match) return ''
  const [start, end] = match.slice(1)
  return (start.length === 2 ? '20' + start : start) + '-' + end.slice(-2)
}

function mapHeaders(row) {
  const columns = new Map()
  const duplicates = []
  row.forEach((cell, index) => {
    const normalized = key(cell).replace(/[^a-z0-9]/g, '')
    if (!normalized) return
    const field = Object.keys(fields).find((name) => fields[name].includes(normalized))
    if (!field) return
    if (columns.has(field)) duplicates.push(field)
    columns.set(field, index)
  })
  return { columns, duplicates }
}

export function parseWorkbook(bytes, defaultBatch) {
  const book = read(bytes, { type: 'array' })
  const issues = [], rows = [], recognizedSheets = [], ignoredSheets = []
  const ids = new Map()
  for (const sheetName of book.SheetNames) {
    const sheet = book.Sheets[sheetName]
    const range = worksheetContentRange(sheet)
    if (!range) {
      ignoredSheets.push(sheetName)
      continue
    }
    const scan = { s: range.s, e: { c: Math.min(range.e.c, range.s.c + 127), r: Math.min(range.e.r, range.s.r + 29) } }
    const options = { header: 1, raw: false, defval: '', blankrows: true }
    const headRows = utils.sheet_to_json(sheet, { ...options, range: scan })
    const headerIndex = headRows.findIndex((row) => {
      const { columns } = mapHeaders(row)
      return columns.has('name') && (columns.has('company') || columns.has('roll'))
    })
    if (headerIndex < 0) {
      ignoredSheets.push(sheetName)
      continue
    }
    recognizedSheets.push(sheetName)
    const { columns, duplicates } = mapHeaders(headRows[headerIndex])
    const missing = required.filter((field) => !columns.has(field))
    if (missing.length || duplicates.length) {
      issues.push({ sheet: sheetName, message: [
        missing.length && 'Missing columns: ' + missing.join(', '),
        duplicates.length && 'Duplicate columns: ' + duplicates.join(', '),
      ].filter(Boolean).join('. ') })
      continue
    }
    const first = range.s.r + headerIndex + 1
    const last = Math.min(range.e.r, first + MAX_STUDENTS + 49)
    if (last < range.e.r || scan.e.c < range.e.c) {
      issues.push({ sheet: sheetName, message: 'Populated cells span ' + utils.encode_range(range) +
        ', beyond the supported scan range. Move any stray data to another sheet or split the workbook.' })
    }
    if (first > last) continue
    const body = utils.sheet_to_json(sheet, {
      ...options, range: { s: { r: first, c: range.s.c }, e: { r: last, c: scan.e.c } },
    })
    const sheetBatch = batchRange(sheetName)
    body.forEach((cells, index) => {
      if (!cells.some((cell) => clean(cell))) return
      const page = { sheet: sheetName, row: first + index + 1 }
      for (const [field, column] of columns) page[field] = clean(cells[column])
      const chosenBatch = page.batch || sheetBatch || clean(defaultBatch)
      page.batch = batchRange(chosenBatch) || chosenBatch
      const absent = required.filter((field) => !page[field])
      if (!page.batch) absent.push('batch')
      if (absent.length) issues.push({ ...page, message: 'Missing required values: ' + absent.join(', ') })
      if (page.batch && sheetBatch && key(page.batch) !== key(sheetBatch)) {
        issues.push({ ...page, message: 'Batch conflicts with worksheet batch ' + sheetBatch + '.' })
      }
      if (page.batch && page.roll) {
        const id = JSON.stringify([key(page.batch), key(page.roll)])
        const earlier = ids.get(id)
        if (earlier) issues.push({ ...page, message: 'Duplicate student ID in this batch. Also at ' + earlier.sheet + ', row ' + earlier.row + '.' })
        else ids.set(id, page)
      }
      rows.push(page)
    })
  }
  if (!rows.length) issues.push({ message: 'No student rows found. Use a header with Name and Company.' })
  if (rows.length > MAX_STUDENTS) issues.push({ message: 'One run supports up to 5,000 students.' })
  const batches = [...new Map(rows.filter((row) => row.batch).map((row) => [key(row.batch), row.batch])).values()]
  return { rows, batches, issues, recognizedSheets, ignoredSheets }
}
