import {
  PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, clip, decodePDFRawStream, endPath,
  popGraphicsState, pushGraphicsState, rectangle,
} from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { issue } from './portrait-matching.js'
import { readDriveFile } from './drive.js'
import { removeBackground } from './cutout.js'
import { sha256 } from './sha256.js'
import { drawPlacementText, loadPlacementFonts, planPlacementText } from './placement-type.js'
import templateUrl from './output/pdf/placement-template.pdf?url'

const W = 595.276
const H = 841.89
const portraitFrame = { x: 299.055, y: 315.362, width: 239.528, height: 338.969 }
const logoFrame = { x: 56.693, y: 512.598, width: 234.331, height: 102.52 }
const inputLimit = 30 * 1024 ** 2
const documentAssetBudget = 320 * 1024 ** 2

function contain(page, image, frame, bottom) {
  const fitHeight = frame.height / image.height
  // The original portrait fills the height with a small bleed at the side edges.
  const smallBleed = bottom && image.width * fitHeight <= frame.width * 1.02 && image.width * fitHeight > frame.width
  const scale = smallBleed ? fitHeight : Math.min(frame.width / image.width, fitHeight)
  const width = image.width * scale
  const height = image.height * scale
  if (smallBleed) page.pushOperators(pushGraphicsState(), rectangle(frame.x, frame.y, frame.width, frame.height), clip(), endPath())
  page.drawImage(image, {
    x: frame.x + (frame.width - width) / 2,
    y: frame.y + (bottom ? 0 : (frame.height - height) / 2),
    width, height,
  })
  if (smallBleed) page.pushOperators(popGraphicsState())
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

async function encodePortrait(canvas) {
  const { width, height } = canvas
  const context = canvas.getContext('2d')
  const pixels = context.getImageData(0, 0, width, height)
  const { data } = pixels
  const alpha = new Uint8Array(width * height)
  for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3]
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      if (!alpha[i]) {
        // Give JPEG adjacent subject color instead of black at the edge of a cutout.
        let neighbor = -1
        if (x > 0 && alpha[i - 1]) neighbor = i - 1
        else if (x + 1 < width && alpha[i + 1]) neighbor = i + 1
        else if (y > 0 && alpha[i - width]) neighbor = i - width
        else if (y + 1 < height && alpha[i + width]) neighbor = i + width
        if (neighbor >= 0) data.set(data.subarray(neighbor * 4, neighbor * 4 + 3), i * 4)
      }
      data[i * 4 + 3] = 255
    }
  }
  context.putImageData(pixels, 0, 0)
  const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: .92 })
  return { bytes: new Uint8Array(await jpeg.arrayBuffer()), alpha, width, height }
}

async function embedPortrait(document, { bytes, alpha, width, height }, reserve) {
  const { context } = document
  const mask = context.flateStream(alpha, {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceGray', BitsPerComponent: 8,
  })
  reserve?.(bytes.length + mask.getContentsSize())
  const image = await document.embedJpg(bytes)
  await image.embed()
  context.lookup(image.ref, PDFRawStream).dict.set(PDFName.of('SMask'), context.register(mask))
  return image
}

async function decodeImage(file, bytes) {
  if (file) return createImageBitmap(file)
  // The Drive response is already in memory. Decode common formats directly so
  // long jobs do not spool each original through Chrome's network Blob store.
  const header = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 12))
  let type
  if (header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47) type = 'image/png'
  else if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) type = 'image/jpeg'
  else if (String.fromCharCode(...header.slice(0, 4)) === 'RIFF' && String.fromCharCode(...header.slice(8, 12)) === 'WEBP') type = 'image/webp'
  if (type && typeof ImageDecoder === 'function' && await ImageDecoder.isTypeSupported(type)) {
    const decoder = new ImageDecoder({ data: bytes, type, preferAnimation: false })
    try {
      const { image } = await decoder.decode()
      return image
    } finally {
      decoder.close()
    }
  }
  return createImageBitmap(new Blob([bytes]))
}

async function prepareImage(asset, portrait) {
  if (Number(asset.size ?? asset.file?.size) > inputLimit) throw new Error('Image exceeds 30 MiB. Supply a smaller source image.')
  const { bytes, sourceHash } = asset.file
    ? { sourceHash: await sha256(await asset.file.arrayBuffer()) }
    : await readDriveFile(asset, inputLimit)
  const bitmap = await decodeImage(asset.file, bytes)
  try {
    const width = bitmap.displayWidth ?? bitmap.width
    const height = bitmap.displayHeight ?? bitmap.height
    if (width * height > 60_000_000) throw new Error('Image exceeds 60 megapixels.')
    const scale = Math.min(1, (portrait ? 1100 : 640) / Math.max(width, height))
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
    const context = canvas.getContext('2d', { willReadFrequently: portrait })
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    if (portrait) {
      let backgroundRemoved = false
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
      const cropped = new OffscreenCanvas(x1 - x0 + 1, y1 - y0 + 1)
      cropped.getContext('2d', { willReadFrequently: true }).drawImage(canvas, x0, y0, cropped.width, cropped.height, 0, 0, cropped.width, cropped.height)
      const canonical = new OffscreenCanvas(128, 128)
      const ctx = canonical.getContext('2d', { willReadFrequently: true })
      ctx.drawImage(cropped, 0, 0, 128, 128)
      const pixelHash = await sha256(ctx.getImageData(0, 0, 128, 128).data)
      const cutoutSha256 = backgroundRemoved
        ? await sha256(await (await cropped.convertToBlob({ type: 'image/png' })).arrayBuffer())
        : undefined
      return { ...await encodePortrait(cropped), sourceHash, pixelHash, backgroundRemoved, cutoutSha256 }
    }
    const prepared = await canvas.convertToBlob({ type: 'image/png' })
    return { bytes: new Uint8Array(await prepared.arrayBuffer()), sourceHash }
  } finally {
    bitmap.close()
  }
}

async function loadPlacementDesign() {
  const [response, faces] = await Promise.all([fetch(templateUrl), loadPlacementFonts()])
  if (!response.ok) throw new Error('The template could not be loaded (HTTP ' + response.status + ').')
  const templateBytes = await response.arrayBuffer()
  const document = await PDFDocument.create()
  document.registerFontkit(fontkit)
  const template = await PDFDocument.load(templateBytes)
  const [background] = await document.embedPages([template.getPage(0)])
  if (Math.abs(background.width - W) > .05 || Math.abs(background.height - H) > .05) throw new Error('Template must be the approved portrait A4 page.')
  return { templateBytes, document, background, fonts: {}, faces }
}

async function finalizeCffFonts({ document, fonts, faces }) {
  const { context } = document
  for (const [style, font] of Object.entries(fonts)) {
    const { source } = faces[style]
    if (!source['CFF ']) continue
    await font.embed()
    const descendant = context.lookup(font.ref, PDFDict).lookup(PDFName.of('DescendantFonts'), PDFArray).lookup(0, PDFDict)
    const descriptor = descendant.lookup(PDFName.of('FontDescriptor'), PDFDict)
    const ref = descriptor.get(PDFName.of('FontFile3'))
    const stream = context.lookup(ref, PDFRawStream)
    const bytes = decodePDFRawStream(stream).decode()
    // Fontkit can write an out-of-range CFF header offSize. PDF readers then silently substitute outlines.
    if (bytes[0] === 1 && (bytes[3] < 1 || bytes[3] > 4)) {
      bytes[3] = 4
      context.assign(ref, context.flateStream(bytes, { Subtype: 'CIDFontType0C' }))
    }
  }
}

function planPage(row, date, { faces }) {
  const issues = []
  const fits = planPlacementText(row, date, faces, (message) => issues.push(issue(row, message)))
  return { fits, issues }
}

async function drawPlacementPage({ document, background, fonts, faces }, fits, portraitImage, logoImage) {
  const page = document.addPage([W, H])
  page.drawPage(background, { x: 0, y: 0, width: W, height: H })
  contain(page, portraitImage, portraitFrame, true)
  if (logoImage) contain(page, logoImage, logoFrame, false)
  await drawPlacementText(page, fits, fonts, faces)
}

export async function previewMatchedPlacement({ row, portrait, logoSelection, date }) {
  const design = await loadPlacementDesign()
  const { document } = design
  const { fits, issues } = planPage(row, date, design)
  const { asset: logo, message } = logoSelection
  if (message) issues.push(issue(row, message))
  const photo = await prepareImage(portrait, true)
  let logoImage
  if (logo) {
    try {
      const prepared = await prepareImage(logo, false)
      logoImage = await document.embedPng(prepared.bytes)
    } catch (error) { issues.push(issue(row, 'Logo ' + logo.path + ': ' + error.message)) }
  }
  await drawPlacementPage(design, fits, await embedPortrait(document, photo), logoImage)
  await finalizeCffFonts(design)
  return { pdf: await document.save(), notices: issues.map(({ message }) => message) }
}

export async function preparePlacementPdf({ rows, portraits, logos, date, workbookHash }, progress) {
  const design = await loadPlacementDesign()
  const { document, templateBytes, faces } = design
  const issues = []
  const planned = []
  for (const row of rows) {
    const { fits, issues: pageIssues } = planPage(row, date, design)
    issues.push(...pageIssues)
    planned.push({ row, ...portraits.get(row), logo: logos.get(row), fits })
  }
  if (issues.length) return { issues }

  const seenPhotos = new Map()
  const cachedLogos = new Map()
  const logoErrors = new Map()
  const manifests = []
  const templateHash = await sha256(templateBytes)
  let assetBytesUsed = 0
  const reserve = (bytes) => {
    assetBytesUsed += bytes
    if (assetBytesUsed > documentAssetBudget) throw new Error('This export exceeds Studio’s 320 MiB prepared-image limit. Build a smaller selection.')
  }
  let lastProgress = -Infinity
  for (const [index, plan] of planned.entries()) {
    const now = performance.now()
    if (index % 25 === 0 || now - lastProgress >= 1000) {
      progress(index, planned.length, 'Preparing portraits and drawing pages')
      lastProgress = now
    }
    const { row, portrait, match, confidence, reason, logo: { asset: logo, method: logoMatch }, fits } = plan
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
        reserve(prepared.bytes.length)
        logoResult = { image: await document.embedPng(prepared.bytes), hash: prepared.sourceHash }
      } catch (error) {
        logoResult = { error: error.message }
        logoErrors.set(logo, 'Could not use “' + logo.path + '”. ' + error.message)
      }
      cachedLogos.set(logo, logoResult)
    }
    if (logoResult.error) continue
    await drawPlacementPage(design, fits, await embedPortrait(document, photo, reserve), logoResult.image)
    manifests.push({
      page: index + 1, sheet: row.sheet, row: row.row, studentId: row.roll || null, studentName: row.name, batch: row.batch,
      company: row.company, portrait: portrait.path, portraitHash: photo.sourceHash, logo: logo.path, logoHash: logoResult.hash, logoMatch,
      portraitMatch: match, portraitMatchConfidence: confidence, portraitMatchReason: reason,
      portraitBackground: photo.backgroundRemoved ? 'removed' : 'original transparency',
      cutoutSha256: photo.cutoutSha256,
      renderedFields: Object.fromEntries(fits.map(([name, fitted]) => [name, fitted.lines.join(' ')])),
      renderedTypography: Object.fromEntries(fits.map(([name, { font, size, lines, horizontalScale }]) =>
        [name, { font, size, lines, horizontalScale }])),
    })
  }
  if (issues.length || logoErrors.size) return { issues, logoErrors }
  if (document.getPageCount() !== rows.length || manifests.length !== rows.length) throw new Error('PDF page count does not match the workbook.')
  await finalizeCffFonts(design)
  document.setTitle('PIBM Placement Results')
  document.setSubject('Generated placement pages')
  const fontSha256 = Object.fromEntries(await Promise.all(Object.values(faces).map(async ({ source, bytes }) =>
    [source.postscriptName, await sha256(bytes)])))
  return { document, manifest: { workbookSha256: workbookHash, templateSha256: templateHash, fontSha256, pages: manifests } }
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
