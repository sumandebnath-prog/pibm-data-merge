import { PDFDocument, rgb } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { key, displayText, studentNameKey } from './workbook.js'
import { readDriveFile } from './drive.js'
import { removeBackground } from './cutout.js'
import templateUrl from './output/pdf/placement-template.pdf?url'

const W = 595.276
const H = 841.89
const navy = rgb(.13, .16, .37)
const white = rgb(1, 1, 1)
const black = rgb(0, 0, 0)
const orange = rgb(1, .49, 0)
const yellow = rgb(1, .78, 0)
const field = (x, top, width, height, size, min, maxLines, style, color, center = false) =>
  ({ x, top, width, height, size, min, maxLines, style, color, center })
const layout = {
  batch: field(56.7, 172, 237, 30, 19.2, 13, 1, 'bold', orange),
  role: field(56.7, 351, 232, 36, 16, 11, 2, 'bold', black),
  sector: field(56.7, 394, 232, 42, 16, 11, 2, 'bold', black),
  package: field(56.7, 446, 232, 73, 50, 25, 1, 'bold', navy),
  name: field(72.3, 548, 200, 70, 26, 15, 3, 'bold', white),
  course: field(72.3, 638, 207, 27, 22, 12, 1, 'bold', white),
  specialization: field(72.3, 667, 207, 42, 20, 11, 2, 'regular', white),
  location: field(309, 580, 217, 39, 15, 10, 2, 'regular', black),
  college: field(309, 661, 220, 47, 15, 10, 3, 'regular', black),
  date: field(56.7, 760, 482, 24, 13, 10, 1, 'bold', yellow, true),
}
const portraitFrame = { x: 298.9, top: 181.8, width: 239.8, height: 344.6 }
const logoFrame = { x: 71.5, top: 238.3, width: 204.5, height: 78.9 }
const imagePattern = /\.(png|jpe?g|webp)$/i
const inputLimit = 30 * 1024 ** 2
const documentAssetBudget = 320 * 1024 ** 2

export function sha256(bytes) {
  return crypto.subtle.digest('SHA-256', bytes).then((hash) =>
    Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join(''))
}

function assetKeys(asset) {
  return [asset.path, asset.name, asset.name.replace(imagePattern, '')].map(key)
}

function assetsIndex(entries, keysFor = assetKeys) {
  const index = new Map()
  for (const asset of entries) {
    if (!imagePattern.test(asset.name)) continue
    for (const value of new Set(keysFor(asset))) {
      if (!index.has(value)) index.set(value, [])
      index.get(value).push(asset)
    }
  }
  return index
}

function exactAsset(index, value, label) {
  const assets = index?.get(key(value.replace(/\\/g, '/'))) || []
  if (assets.length !== 1) {
    throw new Error((assets.length ? 'Ambiguous ' : 'Missing ') + label + ' for “' + value + '”. Use its exact relative filename in Excel if needed.')
  }
  return assets[0]
}

function fitText(value, spec, font, charset) {
  for (const char of value) {
    if (!charset.has(char.codePointAt(0))) throw new Error('The template font does not cover character “' + char + '”.')
  }
  const words = value.split(' ')
  for (let size = spec.size; size >= spec.min; size -= .5) {
    const height = font.heightAtSize(size)
    const lineStep = Math.max(size * 1.1, height)
    const lines = []
    let line = ''
    let wordTooLong = false
    for (const word of words) {
      if (font.widthOfTextAtSize(word, size) > spec.width) {
        wordTooLong = true
        break
      }
      const trial = line ? line + ' ' + word : word
      if (line && font.widthOfTextAtSize(trial, size) > spec.width) {
        lines.push(line)
        line = word
      } else line = trial
    }
    if (line) lines.push(line)
    const measured = height + (lines.length - 1) * lineStep
    if (wordTooLong || lines.length > spec.maxLines || measured > spec.height) continue
    const inset = spec.center ? (spec.height - measured) / 2 : 1
    const firstY = H - spec.top - inset - font.heightAtSize(size, { descender: false })
    return { lines, size, lineStep, firstY }
  }
  throw new Error('Text cannot fit at the minimum readable size. Approve a shorter display value or revise the template.')
}

function fieldsFor(row, date) {
  const packageText = displayText(row.package)
  return {
    batch: 'RESULTS ' + displayText(row.batch),
    role: displayText(row.role),
    sector: displayText(row.sector),
    package: /^[0-9]+(?:[.,][0-9]+)?$/.test(packageText) ? packageText + ' LPA' : packageText,
    name: displayText(row.name).toUpperCase(),
    course: displayText(row.course),
    specialization: displayText(row.specialization),
    location: [row.city, row.state].filter(Boolean).map(displayText).join(', '),
    college: displayText(row.college),
    date: 'Results Till ' + date,
  }
}

function drawText(page, fitted, spec, font) {
  fitted.lines.forEach((line, index) => {
    const inset = spec.center ? (spec.width - font.widthOfTextAtSize(line, fitted.size)) / 2 : 0
    page.drawText(line, {
      x: spec.x + inset, y: fitted.firstY - index * fitted.lineStep,
      size: fitted.size, font, color: spec.color,
    })
  })
}

function contain(page, image, frame, bottom) {
  const scale = Math.min(frame.width / image.width, frame.height / image.height)
  const width = image.width * scale
  const height = image.height * scale
  page.drawImage(image, {
    x: frame.x + (frame.width - width) / 2,
    y: H - frame.top - frame.height + (bottom ? 0 : (frame.height - height) / 2),
    width, height,
  })
}

function portraitBounds(context, width, height) {
  const pixels = context.getImageData(0, 0, width, height).data
  let x0 = width, x1 = -1, y0 = height, y1 = -1, transparent = 0, visible = 0
  let hasAlpha = false
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = pixels[(y * width + x) * 4 + 3]
      if (alpha < 255) hasAlpha = true
      if (alpha < 16) transparent++
      if (alpha < 32) continue
      visible++
      x0 = Math.min(x, x0)
      x1 = Math.max(x, x1)
      y0 = Math.min(y, y0)
      y1 = Math.max(y, y1)
    }
  }
  return { x0, x1, y0, y1, transparent, visible, hasAlpha }
}

async function prepareImage(asset, portrait) {
  if (Number(asset.size ?? asset.file?.size) > inputLimit) throw new Error('Image exceeds 30 MiB. Supply a smaller source image.')
  const blob = asset.file ?? await readDriveFile(asset)
  if (blob.size > inputLimit) throw new Error('Image exceeds 30 MiB.')
  const sourceHash = await sha256(await blob.arrayBuffer())
  const bitmap = await createImageBitmap(blob)
  try {
    if (bitmap.width * bitmap.height > 60_000_000) throw new Error('Image exceeds 60 megapixels.')
    const scale = Math.min(1, (portrait ? 1100 : 640) / Math.max(bitmap.width, bitmap.height))
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)))
    const context = canvas.getContext('2d', { willReadFrequently: portrait })
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    let cropped = canvas
    let pixelHash = ''
    let backgroundRemoved = false
    if (portrait) {
      const total = canvas.width * canvas.height
      let bounds = portraitBounds(context, canvas.width, canvas.height)
      if (!bounds.hasAlpha) {
        await removeBackground(canvas)
        bounds = portraitBounds(context, canvas.width, canvas.height)
        backgroundRemoved = true
        if (bounds.transparent < total * .01) {
          throw new Error('Automatic removal found too little background. Replace this source with an approved transparent cutout.')
        }
      }
      const { x0, x1, y0, y1, visible } = bounds
      if (visible < total * .02 || x1 <= x0 || y1 <= y0) {
        throw new Error('The portrait has too little visible content. Replace the source photo.')
      }
      cropped = new OffscreenCanvas(x1 - x0 + 1, y1 - y0 + 1)
      cropped.getContext('2d').drawImage(canvas, x0, y0, cropped.width, cropped.height, 0, 0, cropped.width, cropped.height)
      const canonical = new OffscreenCanvas(128, 128)
      const ctx = canonical.getContext('2d', { willReadFrequently: true })
      ctx.drawImage(cropped, 0, 0, 128, 128)
      pixelHash = await sha256(ctx.getImageData(0, 0, 128, 128).data)
    }
    const prepared = await cropped.convertToBlob({ type: 'image/png' })
    return { bytes: new Uint8Array(await prepared.arrayBuffer()), sourceHash, pixelHash, backgroundRemoved }
  } finally {
    bitmap.close()
  }
}

async function assetBytes(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error('A template or font could not be loaded (HTTP ' + response.status + ').')
  return response.arrayBuffer()
}

const fontUrl = (name) => import.meta.env.BASE_URL.replace(/\/?$/, '/') + 'fonts/SourceSans3-' + name + '.ttf'
const issue = (row, message) => ({ sheet: row.sheet, row: row.row, roll: row.roll, name: row.name, batch: row.batch, message })

function portraitChoiceId(asset) {
  return asset.source === 'drive'
    ? JSON.stringify(['drive', asset.id, asset.version])
    : JSON.stringify(['local', asset.path, asset.file.size, asset.file.lastModified])
}

function portraitReview(row, candidates, message) {
  const paths = new Map()
  for (const asset of candidates) paths.set(asset.path, (paths.get(asset.path) || 0) + 1)
  return {
    ...issue(row, message),
    review: {
      rowId: JSON.stringify([row.sheet, row.row]),
      choices: candidates.map((asset) => ({
        id: portraitChoiceId(asset),
        label: asset.path + (paths.get(asset.path) > 1 && asset.source === 'drive' ? ' · Drive ID ' + asset.id : ''),
      })),
    },
  }
}

function planPortraits(rows, sources, photoChoices) {
  const photoIndexes = new Map(sources.map(({ batch, assets }) => [key(batch), {
    files: assetsIndex(assets),
    names: assetsIndex(assets, (asset) => [studentNameKey(asset.name.replace(imagePattern, ''))]),
  }]))
  const nameCounts = new Map()
  const nameId = (row) => JSON.stringify([key(row.batch), studentNameKey(row.name)])
  for (const row of rows) {
    const id = nameId(row)
    nameCounts.set(id, (nameCounts.get(id) || 0) + 1)
  }

  const issues = []
  const portraits = new Map()
  const claimed = new Map()
  for (const row of rows) {
    const index = photoIndexes.get(key(row.batch))
    const candidates = (row.photoFile
      ? index?.files.get(key(row.photoFile.replace(/\\/g, '/')))
      : index?.names.get(studentNameKey(row.name))) || []
    const rowId = JSON.stringify([row.sheet, row.row])
    const savedChoice = photoChoices.get(rowId)
    if (!candidates.length) {
      const expected = row.photoFile ? 'filename “' + row.photoFile + '”' : 'full name “' + row.name + '”'
      issues.push(issue(row, 'No portrait matches the exact ' + expected + ' in this batch folder.'))
      continue
    }
    const needsReview = candidates.length > 1 || (!row.photoFile && nameCounts.get(nameId(row)) > 1)
    const selection = savedChoice ? candidates.filter((asset) => portraitChoiceId(asset) === savedChoice) : candidates
    if ((needsReview && !savedChoice) || selection.length !== 1) {
      const message = savedChoice
        ? 'The selected portrait changed or is no longer unique. Review the current files.'
        : 'Ambiguous portrait match for “' + row.name + '” in this batch. Review the matching rows and files.'
      issues.push(portraitReview(row, candidates, message))
      continue
    }
    const portrait = selection[0]
    portraits.set(row, { portrait, reviewed: Boolean(savedChoice) })
    const assetId = portrait.source === 'drive' ? portrait.id : portrait
    if (!claimed.has(assetId)) claimed.set(assetId, [])
    claimed.get(assetId).push({ row, candidates })
  }
  for (const claims of claimed.values()) {
    if (claims.length < 2) continue
    claims.forEach(({ row, candidates }, index) => {
      const other = claims[index === 0 ? 1 : 0].row
      issues.push(portraitReview(row, candidates, 'The same portrait file is selected for another row at ' + other.sheet + ', row ' + other.row + '. Choose distinct portraits.'))
    })
  }
  return { portraits, issues }
}

export async function preparePlacementPdf({ rows, sources, logoAssets, date, workbookHash, photoChoices = new Map() }, progress) {
  const { portraits, issues } = planPortraits(rows, sources, photoChoices)
  if (issues.length) return { issues }
  const [templateBytes, regular, bold] = await Promise.all([
    assetBytes(templateUrl), assetBytes(fontUrl('Regular')), assetBytes(fontUrl('Bold')),
  ])
  const document = await PDFDocument.create()
  document.registerFontkit(fontkit)
  const template = await PDFDocument.load(templateBytes)
  const [background] = await document.embedPages([template.getPage(0)])
  if (Math.abs(background.width - W) > .05 || Math.abs(background.height - H) > .05) throw new Error('Template must be the approved portrait A4 page.')
  const fonts = {
    regular: await document.embedFont(regular, { subset: true }),
    bold: await document.embedFont(bold, { subset: true }),
  }
  const charsets = Object.fromEntries(Object.entries(fonts).map(([style, font]) => [style, new Set(font.getCharacterSet())]))
  const logoIndex = assetsIndex(logoAssets)
  const planned = []
  const companiesByLogo = new Map()
  for (const row of rows) {
    const report = (message) => issues.push(issue(row, message))
    let logo
    try {
      logo = exactAsset(logoIndex, row.logoFile || row.company, 'company logo')
      const earlier = companiesByLogo.get(logo)
      if (earlier && key(earlier) !== key(row.company)) report('This logo file is also assigned to company “' + earlier + '”.')
      else companiesByLogo.set(logo, row.company)
    } catch (error) { report(error.message) }
    const fits = []
    for (const [name, value] of Object.entries(fieldsFor(row, date))) {
      const spec = layout[name]
      try { fits.push([name, fitText(value, spec, fonts[spec.style], charsets[spec.style])]) }
      catch (error) { report(name + ': ' + error.message) }
    }
    const { portrait, reviewed } = portraits.get(row)
    planned.push({ row, portrait, reviewed, logo, fits })
  }
  if (issues.length) return { issues }

  const seenPhotos = new Map()
  const cachedLogos = new Map()
  const manifests = []
  const templateHash = await sha256(templateBytes)
  let assetBytesUsed = 0
  const reserve = (bytes) => {
    assetBytesUsed += bytes.length
    if (assetBytesUsed > documentAssetBudget) throw new Error('The prepared images exceed the 320 MiB prototype budget. Reduce source resolution or use the production chunked renderer.')
  }
  for (const [index, plan] of planned.entries()) {
    if (index % 25 === 0) progress(index, planned.length, 'Preparing portraits and drawing pages')
    const { row, portrait, reviewed, logo, fits } = plan
    let photo
    try {
      photo = await prepareImage(portrait, true)
      const previous = seenPhotos.get(photo.sourceHash) ?? seenPhotos.get(photo.pixelHash)
      if (previous) {
        issues.push(issue(row, 'Duplicate portrait content. Also used at ' + previous.sheet + ', row ' + previous.row + '.'))
        continue
      }
      seenPhotos.set(photo.sourceHash, row)
      seenPhotos.set(photo.pixelHash, row)
    } catch (error) {
      issues.push(issue(row, 'Portrait ' + portrait.path + ': ' + error.message))
      continue
    }
    let logoResult = cachedLogos.get(logo)
    if (!logoResult) {
      try {
        const prepared = await prepareImage(logo, false)
        reserve(prepared.bytes)
        logoResult = { image: await document.embedPng(prepared.bytes), hash: prepared.sourceHash }
      } catch (error) {
        logoResult = { error: error.message }
      }
      cachedLogos.set(logo, logoResult)
    }
    if (logoResult.error) {
      issues.push(issue(row, 'Logo ' + logo.path + ': ' + logoResult.error))
      continue
    }
    reserve(photo.bytes)
    const page = document.addPage([W, H])
    page.drawPage(background, { x: 0, y: 0, width: W, height: H })
    contain(page, await document.embedPng(photo.bytes), portraitFrame, true)
    contain(page, logoResult.image, logoFrame, false)
    for (const [name, fitted] of fits) drawText(page, fitted, layout[name], fonts[layout[name].style])
    manifests.push({
      page: index + 1, sheet: row.sheet, row: row.row, studentId: row.roll || null, studentName: row.name, batch: row.batch,
      company: row.company, portrait: portrait.path, portraitHash: photo.sourceHash, logo: logo.path, logoHash: logoResult.hash,
      portraitMatch: reviewed ? 'reviewed' : row.photoFile ? 'explicit filename' : 'exact full name',
      portraitBackground: photo.backgroundRemoved ? 'removed' : 'original transparency',
      cutoutSha256: photo.backgroundRemoved ? await sha256(photo.bytes) : undefined,
      renderedFields: Object.fromEntries(fits.map(([name, fitted]) => [name, fitted.lines.join(' ')])),
    })
  }
  if (issues.length) return { issues }
  if (document.getPageCount() !== rows.length || manifests.length !== rows.length) throw new Error('PDF page count does not match the workbook.')
  document.setTitle('PIBM Placement Results')
  document.setSubject('Generated placement pages')
  return { document, manifest: { workbookSha256: workbookHash, templateSha256: templateHash, pages: manifests } }
}

export async function previewPlacementPage(document, number) {
  const preview = await PDFDocument.create()
  const [page] = await preview.copyPages(document, [number - 1])
  preview.addPage(page)
  return preview.save()
}

export async function savePlacementPdf({ document, manifest }, progress) {
  progress(manifest.pages.length, manifest.pages.length, 'Saving the PDF')
  const pdf = await document.save()
  return { pdf, manifest }
}
