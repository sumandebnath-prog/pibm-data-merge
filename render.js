import {
  PDFArray, PDFDict, PDFDocument, PDFImage, PDFName, PDFNumber, PDFObjectCopier, PDFRawStream, PDFRef,
  clip, decodePDFRawStream, degrees, drawImage, endPath,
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

function drawPlacementImage(page, image, frame) {
  if (image instanceof PDFImage) {
    page.drawImage(image, frame)
    return
  }
  // The copied XObject already owns its color stream and soft mask in this document.
  const name = page.node.newXObject('Image', image.ref)
  const zero = degrees(0)
  page.pushOperators(...drawImage(name, { ...frame, rotate: zero, xSkew: zero, ySkew: zero }))
}

function drawAdjustedImage(page, image, frame, adjustment) {
  const { x, y, width, height } = frame
  const ratio = adjustment.fit === 'fill' ? Math.max : Math.min
  const scale = ratio(width / image.width, height / image.height) * adjustment.zoom
  const imageWidth = image.width * scale
  const imageHeight = image.height * scale
  const offsetX = adjustment.x * Math.abs(imageWidth - width) / 2
  const offsetY = adjustment.y * Math.abs(imageHeight - height) / 2
  page.pushOperators(pushGraphicsState(), rectangle(x, y, width, height), clip(), endPath())
  drawPlacementImage(page, image, {
    x: x + (width - imageWidth) / 2 + offsetX, y: y + (height - imageHeight) / 2 + offsetY,
    width: imageWidth, height: imageHeight,
  })
  page.pushOperators(popGraphicsState())
}

function drawPortrait(page, image, adjustment) {
  if (adjustment) {
    drawAdjustedImage(page, image, portraitFrame, adjustment)
    return
  }
  const { x, y, width, height } = portraitFrame
  const imageWidth = image.width * height / image.height
  page.pushOperators(pushGraphicsState(), rectangle(x, y, width, height), clip(), endPath())
  drawPlacementImage(page, image, { x: x + (width - imageWidth) / 2, y, width: imageWidth, height })
  page.pushOperators(popGraphicsState())
}

function drawLogo(page, image, adjustment) {
  if (adjustment) {
    drawAdjustedImage(page, image, logoFrame, adjustment)
    return
  }
  const { x, y, width: frameWidth, height: frameHeight } = logoFrame
  const scale = Math.min(frameWidth / image.width, frameHeight / image.height)
  const width = image.width * scale
  const height = image.height * scale
  drawPlacementImage(page, image, { x: x + (frameWidth - width) / 2, y: y + (frameHeight - height) / 2, width, height })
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

async function drawPlacementPage({ document, background, fonts, faces }, fits, portraitImage, logoImage, layout = {}) {
  const page = document.addPage([W, H])
  page.drawPage(background, { x: 0, y: 0, width: W, height: H })
  drawPortrait(page, portraitImage, layout.portrait)
  if (logoImage) drawLogo(page, logoImage, layout.logo)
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
      portraitPixelHash: photo.pixelHash,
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
  return { pdf, manifest: { ...manifest, pdfSha256: await sha256(pdf) } }
}

export async function prepareProofImage(file, kind) {
  if (kind !== 'portrait' && kind !== 'logo') throw new Error('Choose a portrait or logo replacement.')
  const image = await prepareImage({ file }, kind === 'portrait')
  const { bytes, alpha, width, height, sourceHash, pixelHash, backgroundRemoved, cutoutSha256 } = image
  const metadata = new TextEncoder().encode(JSON.stringify({
    kind, width, height, sourceHash, pixelHash, backgroundRemoved, cutoutSha256, colorLength: bytes.length,
  }))
  const length = new Uint8Array(4)
  new DataView(length.buffer).setUint32(0, metadata.length)
  const mask = alpha ? await new Response(new Blob([alpha]).stream().pipeThrough(new CompressionStream('deflate'))).blob() : null
  const blob = new Blob(mask ? [length, metadata, bytes, mask] : [length, metadata, bytes])
  if (blob.size > 4 * 1024 ** 2) throw new Error('The prepared image exceeds the pilot image limit.')
  return { blob, kind, cutout: cutoutSha256 || null }
}

async function unpackProofImage(blob, asset, kind) {
  if (!blob || blob.size !== asset.size || blob.size < 5 || blob.size > 4 * 1024 ** 2) {
    throw new Error('The prepared replacement image is missing or has the wrong size.')
  }
  const bytes = await blob.arrayBuffer()
  if (await sha256(bytes) !== asset.digest) throw new Error('The prepared image checksum changed.')
  const length = new DataView(bytes).getUint32(0)
  if (length < 2 || length > 1024 || length + 4 >= bytes.byteLength) throw new Error('Invalid prepared image header.')
  const meta = JSON.parse(new TextDecoder().decode(bytes.slice(4, 4 + length)))
  const maskAt = 4 + length + meta.colorLength
  if (meta.kind !== kind || !/^[a-f0-9]{64}$/.test(meta.sourceHash ?? '')
    || !Number.isInteger(meta.colorLength) || meta.colorLength < 1 || maskAt > bytes.byteLength
    || (meta.cutoutSha256 || null) !== (asset.cutout || null)
    || Boolean(meta.backgroundRemoved) !== Boolean(meta.cutoutSha256)) {
    throw new Error('The replacement image does not match its approved asset.')
  }
  // pdf-lib's JPEG decoder reads the entire backing buffer, so pass just the color stream.
  const color = new Uint8Array(bytes.slice(length + 4, maskAt))
  if (kind === 'logo') {
    if (maskAt !== bytes.byteLength) throw new Error('Invalid prepared logo data.')
    return { ...meta, bytes: color }
  }
  if (![meta.width, meta.height].every((side) => Number.isInteger(side) && side >= 1 && side <= 1100)
    || !/^[a-f0-9]{64}$/.test(meta.pixelHash ?? '') || maskAt === bytes.byteLength) {
    throw new Error('Invalid prepared portrait dimensions or mask.')
  }
  const reader = blob.slice(maskAt).stream().pipeThrough(new DecompressionStream('deflate')).getReader()
  const alpha = new Uint8Array(meta.width * meta.height)
  let offset = 0
  try {
    let chunk = await reader.read()
    while (!chunk.done) {
      if (offset + chunk.value.length > alpha.length) throw new Error('The portrait mask exceeds its declared dimensions.')
      alpha.set(chunk.value, offset)
      offset += chunk.value.length
      chunk = await reader.read()
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
  if (offset !== alpha.length) throw new Error('The portrait mask is incomplete.')
  return { ...meta, bytes: color, alpha }
}

function reusePageImages(source, page, copier) {
  const resources = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict)
  const images = resources?.entries().filter(([, ref]) => {
    const stream = source.context.lookup(ref)
    return ref instanceof PDFRef && stream instanceof PDFRawStream
      && stream.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')
  }) ?? []
  const [portrait, logo] = images.map(([, ref]) => ref)
  const imageDict = (ref) => source.context.lookup(ref, PDFRawStream).dict
  if (images.length !== 2 || !imageDict(portrait).has(PDFName.of('SMask'))
    || imageDict(portrait).get(PDFName.of('Filter')) !== PDFName.of('DCTDecode')
    || imageDict(logo).get(PDFName.of('Filter')) !== PDFName.of('FlateDecode')) {
    throw new Error('Studio could not verify the original portrait and logo objects for this page.')
  }
  return [portrait, logo].map((ref) => {
    const dict = imageDict(ref)
    return {
      ref: copier.copy(ref),
      width: dict.lookup(PDFName.of('Width'), PDFNumber).asNumber(),
      height: dict.lookup(PDFName.of('Height'), PDFNumber).asNumber(),
    }
  })
}

const proofTextFields = new Set(['name', 'role', 'sector', 'package', 'course', 'specialization', 'city', 'state', 'college'])

export async function redrawProofPages(pdf, manifest, rows, edits, assets = {}) {
  const source = await PDFDocument.load(pdf)
  if (source.getPageCount() !== manifest.pages.length) throw new Error('The original PDF and page manifest disagree.')
  const design = await loadPlacementDesign()
  if (await sha256(design.templateBytes) !== manifest.templateSha256) {
    throw new Error('Install the Studio template used to build this proof before editing.')
  }
  for (const { source: face, bytes } of Object.values(design.faces)) {
    if (manifest.fontSha256?.[face.postscriptName] !== await sha256(bytes)) {
      throw new Error('A bundled Studio font has changed since this proof was built.')
    }
  }

  const corrections = new Map()
  for (const { page, target, value } of edits) {
    if (!Number.isInteger(page) || !manifest.pages[page - 1]) throw new Error('An edited page is outside this proof.')
    if (!corrections.has(page - 1)) corrections.set(page - 1, { fields: {}, layout: {}, replacements: {} })
    const change = corrections.get(page - 1)
    if (proofTextFields.has(target)) {
      if (typeof value !== 'string' || !value.trim()) throw new Error('Enter a valid placement text value.')
      change.fields[target] = value
    } else if (target === 'portraitLayout' || target === 'logoLayout') {
      if (!['fit', 'fill'].includes(value?.fit) || ![value.zoom, value.x, value.y].every(Number.isFinite)
        || value.zoom < .5 || value.zoom > 2 || Math.max(Math.abs(value.x), Math.abs(value.y)) > 1) {
        throw new Error('The image adjustment is outside its allowed frame.')
      }
      change.layout[target === 'portraitLayout' ? 'portrait' : 'logo'] = value
    } else if (target === 'portrait' || target === 'logo') {
      change.replacements[target] = await unpackProofImage(assets[value.id], value, target)
    } else {
      throw new Error('A proposed placement change is unsupported.')
    }
  }
  const identities = new Map()
  for (const [index, entry] of manifest.pages.entries()) {
    const portrait = corrections.get(index)?.replacements.portrait
    for (const identity of [portrait?.sourceHash ?? entry.portraitHash, portrait?.pixelHash ?? entry.portraitPixelHash]) {
      if (!identity) continue
      const previous = identities.get(identity)
      if (previous != null && previous !== index &&
        (portrait || corrections.get(previous)?.replacements.portrait)) {
        throw new Error('The replacement portrait duplicates the image on page ' + (previous + 1) + ' or ' + (index + 1) + '.')
      }
      identities.set(identity, index)
    }
  }
  const originalRows = new Map(rows.map((row) => [JSON.stringify([row.sheet, row.row]), row]))
  const copiedImages = PDFObjectCopier.for(source.context, design.document.context)
  const replacementIndices = new Map()
  for (const [index, { fields, layout, replacements }] of corrections) {
    const entry = manifest.pages[index]
    const origin = originalRows.get(JSON.stringify([entry.sheet, entry.row]))
    if (!origin || origin.name !== (entry.sourceStudentName ?? entry.studentName) || origin.company !== entry.company) {
      throw new Error('The original workbook row does not match page ' + entry.page + '.')
    }
    const cutoff = entry.renderedFields?.date?.match(/^Results Till (.+)$/)?.[1]
    if (!cutoff || (entry.portraitBackground === 'removed' && entry.cutoutReview !== 'approved')) {
      throw new Error('Page ' + entry.page + ' is missing its original cutoff or cutout approval.')
    }
    const row = { ...origin, batch: entry.batch, ...fields }
    const { fits, issues } = planPage(row, cutoff, design)
    if (issues.length) throw new Error('Page ' + entry.page + ' — ' + issues.map(({ message }) => message).join(' '))
    const [originalPortrait, originalLogo] = reusePageImages(source, source.getPage(index), copiedImages)
    const newPortrait = replacements.portrait
    const newLogo = replacements.logo
    const portrait = newPortrait ? await embedPortrait(design.document, newPortrait) : originalPortrait
    const logo = newLogo ? await design.document.embedPng(newLogo.bytes) : originalLogo
    if ((newPortrait && (portrait.width !== newPortrait.width || portrait.height !== newPortrait.height))
      || (newLogo && Math.max(logo.width, logo.height) > 640)) {
      throw new Error('A prepared replacement did not pass its image dimension checks.')
    }
    replacementIndices.set(index, design.document.getPageCount())
    await drawPlacementPage(design, fits, portrait, logo, layout)
    manifest.pages[index] = {
      ...entry, studentName: row.name, sourceStudentName: entry.sourceStudentName ?? entry.studentName,
      proofreadEdits: fields, proofreadImageLayout: layout,
      ...(newPortrait ? {
        portrait: 'Proofreading replacement', portraitHash: newPortrait.sourceHash, portraitPixelHash: newPortrait.pixelHash,
        portraitMatch: 'proofreading replacement', portraitMatchConfidence: undefined, portraitMatchReason: undefined,
        portraitBackground: newPortrait.backgroundRemoved ? 'removed' : 'original transparency',
        cutoutSha256: newPortrait.cutoutSha256, cutoutReview: newPortrait.cutoutSha256 ? 'approved' : undefined,
      } : {}),
      ...(newLogo ? { logo: 'Proofreading replacement', logoHash: newLogo.sourceHash, logoMatch: 'proofreading replacement' } : {}),
      renderedFields: Object.fromEntries(fits.map(([name, fitted]) => [name, fitted.lines.join(' ')])),
      renderedTypography: Object.fromEntries(fits.map(([name, { font, size, lines, horizontalScale }]) =>
        [name, { font, size, lines, horizontalScale }])),
    }
  }
  await finalizeCffFonts(design)
  const output = await PDFDocument.create()
  const originals = source.getPageIndices().filter((index) => !replacementIndices.has(index))
  const kept = await output.copyPages(source, originals)
  const replacements = await output.copyPages(design.document, [...replacementIndices.values()])
  let keptIndex = 0
  for (const index of source.getPageIndices()) {
    output.addPage(replacementIndices.has(index) ? replacements[replacementIndices.get(index)] : kept[keptIndex++])
  }
  output.setTitle('PIBM Placement Results')
  output.setSubject('Generated placement pages with reviewed text corrections')
  return { pdf: await output.save(), manifest }
}
