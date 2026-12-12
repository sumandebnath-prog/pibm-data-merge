import {
  PDFArray, PDFHexString, PDFNumber, PDFOperator, PDFOperatorNames, beginText, endText,
  popGraphicsState, pushGraphicsState, rgb, setFillingColor, setFontAndSize, setTextMatrix,
} from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { displayText } from './workbook.js'

const fontFiles = {
  regular: 'Geologica-Regular.ttf',
  semibold: 'Geologica-SemiBold.ttf',
  bold: 'Geologica-Bold.ttf',
  extrabold: 'Geologica-ExtraBold.ttf',
  black: 'Geologica-Black.ttf',
  package: 'texgyreadventor-bold.otf',
}

let loadedFonts
export function loadPlacementFonts() {
  const base = import.meta.env.BASE_URL.replace(/\/?$/, '/') + 'fonts/placement/'
  loadedFonts ??= Promise.all(Object.entries(fontFiles).map(async ([style, file]) => {
    const response = await fetch(base + file)
    if (!response.ok) throw new Error('The PDF font ' + file + ' could not be loaded (HTTP ' + response.status + ').')
    const bytes = new Uint8Array(await response.arrayBuffer())
    const source = fontkit.create(bytes)
    return [style, { source, bytes, charset: new Set(source.characterSet) }]
  })).then(Object.fromEntries).catch((error) => {
    loadedFonts = undefined
    throw error
  })
  return loadedFonts
}

// Positions and leading are in PDF points from the bottom of the approved A4 master.
const black = rgb(0, 0, 0), white = rgb(1, 1, 1)
const frame = (x, width, baseline, top, bottom) => ({ x, width, baseline, top, bottom })
const layout = {
  batch: { ...frame(56.6929, 234.331, 649.75472, 666, 631), size: 19.2334, min: 13, lines: 1, style: 'extrabold', color: rgb(1, .467, 0) },
  role: { ...frame(56.6929, 234.331, 465.1593, 491, 453), size: 16, min: 11, leading: 19.2, lines: 3, style: 'semibold', color: black },
  sector: { ...frame(56.6929, 234.331, 416.0721, 448, 404), size: 16, min: 11, leading: 19.2, lines: 3, style: 'semibold', color: black },
  package: { ...frame(56.6929, 234.331, 339.5479, 398, 321), size: 50, min: 25, lines: 1, style: 'package', color: rgb(.145, .169, .384), horizontalScale: 1.064 },
  name: { ...frame(72.2835, 200, 265.834, 302, 222), size: 25, min: 15, leading: 30, lines: 3, style: 'black', color: white },
  course: { ...frame(72.2835, 210, 178.2529, 214, 176), size: 22, min: 12, leading: 26.4, lines: 2, style: 'bold', color: white },
  specialization: { ...frame(72.2835, 210, 154.2529, 173, 132), size: 20, min: 11, leading: 24, lines: 2, style: 'regular', color: white },
  location: { ...frame(308.9764, 224, 245.5539, 264, 223), size: 15, min: 10, leading: 20, lines: 2, style: 'regular', color: black },
  college: { ...frame(308.9764, 224, 166.3389, 184, 131), size: 15, min: 10, leading: 19.995, lines: 3, style: 'regular', color: black },
  date: { ...frame(56.6929, 481.8902, 63.7795, 81, 57), size: 13, min: 10, lines: 1, style: 'semibold', color: rgb(.964, .743, .139), center: true, ordinal: true },
}

function fieldsFor(row, date) {
  const amount = displayText(row.package)
  return {
    batch: 'RESULTS ' + displayText(row.batch),
    role: displayText(row.role).toUpperCase(),
    sector: displayText(row.sector).toUpperCase(),
    package: /^[0-9]+(?:[.,][0-9]+)?$/.test(amount) ? amount + ' LPA' : amount,
    name: displayText(row.name).toUpperCase(),
    course: displayText(row.course).toUpperCase(),
    specialization: displayText(row.specialization),
    location: [row.city, row.state].filter(Boolean).map(displayText).join(', '),
    college: displayText(row.college),
    date: 'Results Till ' + displayText(date),
  }
}

function shapeLine(text, source, { ordinal }) {
  const suffix = ordinal && text.match(/\b\d{1,2}(st|nd|rd|th)\b/i)
  const end = suffix ? suffix.index + suffix[0].length : 0
  const parts = suffix ? [
    { text: text.slice(0, end - 2), scale: 1, rise: 0 },
    { text: suffix[1], scale: 7.579 / 13, rise: 4.329 / 13 },
    { text: text.slice(end), scale: 1, rise: 0 },
  ] : [{ text, scale: 1, rise: 0 }]
  let advance = 0, left = 0, right = 0, top = 0, bottom = 0
  const runs = parts.filter((part) => part.text).map((part) => {
    const { glyphs, positions } = source.layout(part.text)
    const scale = part.scale / source.unitsPerEm
    const start = advance
    let y = 0
    glyphs.forEach((glyph, index) => {
      if (!glyph.id) throw new Error('The PDF font cannot shape this text.')
      const { minX, maxX, minY, maxY } = glyph.bbox
      const { xAdvance, yAdvance, xOffset, yOffset } = positions[index]
      if (minX < maxX && minY < maxY) {
        left = Math.min(left, advance + (minX + xOffset) * scale)
        right = Math.max(right, advance + (maxX + xOffset) * scale)
        top = Math.max(top, part.rise + y + (maxY + yOffset) * scale)
        bottom = Math.min(bottom, part.rise + y + (minY + yOffset) * scale)
      }
      advance += xAdvance * scale
      y += yAdvance * scale
    })
    return { ...part, start, glyphs, positions, units: source.unitsPerEm }
  })
  return { text, runs, advance, left, width: Math.max(right, advance) - left, top, bottom }
}

function wrapText(words, measure, size, width, limit) {
  const lines = []
  let current = ''
  for (const word of words) {
    const candidate = current ? current + ' ' + word : word
    if (measure(candidate).width * size <= width) {
      current = candidate
      continue
    }
    if (!current || lines.length + 1 === limit || measure(word).width * size > width) return
    lines.push(measure(current))
    current = word
  }
  if (current) lines.push(measure(current))
  return lines
}

function fitText(value, spec, { source, charset }) {
  for (const char of value) {
    if (!charset.has(char.codePointAt(0))) throw new Error('The PDF font does not contain “' + char + '”.')
  }
  const cache = new Map()
  const measure = (text) => {
    if (!cache.has(text)) cache.set(text, shapeLine(text, source, spec))
    return cache.get(text)
  }
  const words = value.split(' ')
  const horizontalScale = spec.horizontalScale ?? 1
  let size = spec.size
  for (;;) {
    const lines = wrapText(words, measure, size * horizontalScale, spec.width, spec.lines)
    if (lines?.length) {
      const step = (spec.leading ?? spec.size) * size / spec.size
      const highest = Math.max(...lines.map((line, i) => line.top * size - i * step))
      const lowest = Math.min(...lines.map((line, i) => line.bottom * size - i * step))
      const minY = spec.bottom - lowest, maxY = spec.top - highest
      if (minY <= maxY) {
        const baseline = Math.min(maxY, Math.max(minY, spec.baseline))
        return { lines: lines.map((line) => line.text), size, step, baseline, horizontalScale, font: source.postscriptName }
      }
    }
    if (size === spec.min) break
    size = Math.max(spec.min, size - .25)
  }
  throw new Error('Text does not fit this frame at the minimum readable size. Use a shorter approved display value.')
}

export function planPlacementText(row, date, faces, reportIssue) {
  const fits = []
  for (const [name, value] of Object.entries(fieldsFor(row, date))) {
    const spec = layout[name]
    try { fits.push([name, fitText(value.normalize('NFC'), spec, faces[spec.style])]) }
    catch (error) { reportIssue(name + ': ' + error.message) }
  }
  return fits
}

function drawRun(page, font, run, x, y, size, horizontalScale) {
  const encoded = font.encodeText(run.text).asString()
  const { glyphs, positions, units } = run
  if (encoded.length !== glyphs.length * 4) throw new Error('Unexpected PDF glyph encoding.')
  const operators = []
  let cursorX = 0, cursorY = 0, nominalX, activeY, sequence, hex = ''
  const flushHex = () => {
    if (hex) sequence.push(PDFHexString.of(hex))
    hex = ''
  }
  const flushRun = () => {
    flushHex()
    if (sequence) operators.push(PDFOperator.of(PDFOperatorNames.ShowTextAdjusted, [sequence]))
  }
  glyphs.forEach((glyph, index) => {
    const { xAdvance, yAdvance, xOffset, yOffset } = positions[index]
    const glyphX = cursorX + xOffset, glyphY = cursorY + yOffset
    if (glyphY !== activeY) {
      flushRun()
      activeY = glyphY
      nominalX = glyphX
      sequence = PDFArray.withContext(page.doc.context)
      operators.push(setTextMatrix(horizontalScale, 0, 0, 1, x + glyphX * size * horizontalScale / units, y + glyphY * size / units))
    }
    const kerning = (nominalX - glyphX) * 1000 / units
    if (kerning) {
      flushHex()
      sequence.push(PDFNumber.of(kerning))
    }
    hex += encoded.slice(index * 4, index * 4 + 4)
    nominalX = glyphX + glyph.advanceWidth
    cursorX += xAdvance
    cursorY += yAdvance
  })
  flushRun()
  page.pushOperators(...operators)
}

export async function drawPlacementText(page, fits, fonts, faces) {
  const keys = new Map()
  for (const [name, fit] of fits) {
    const spec = layout[name]
    const face = faces[spec.style]
    const font = fonts[spec.style] ??= await page.doc.embedFont(face.bytes, { subset: true })
    if (!keys.has(font)) keys.set(font, page.node.newFontDictionary(font.name, font.ref))
    page.pushOperators(pushGraphicsState(), beginText(), setFillingColor(spec.color))
    fit.lines.forEach((text, index) => {
      const line = shapeLine(text, face.source, spec)
      const xSize = fit.size * fit.horizontalScale
      const inset = spec.center ? (spec.width - line.advance * xSize) / 2 : -line.left * xSize
      const y = fit.baseline - index * fit.step
      for (const run of line.runs) {
        const size = fit.size * run.scale
        page.pushOperators(setFontAndSize(keys.get(font), size))
        drawRun(page, font, run, spec.x + inset + run.start * xSize, y + run.rise * fit.size, size, fit.horizontalScale)
      }
    })
    page.pushOperators(endText(), popGraphicsState())
  }
}
