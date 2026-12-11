import { key, studentNameKey, studentRowId } from './workbook.js'
import { assetChoiceId, assetsIndex, describeFiles, imagePattern, imageStem } from './image-assets.js'
import { comparePortraitNames, fallbackNameKeys, filePortraitName, primaryNameKeys, studentPortraitName } from './portrait-names.js'

const photoName = (asset) => imageStem(asset.name)
export const MINIMUM_AUTOMATIC_CONFIDENCE = 86

export const issue = (row, message) => ({ rowId: studentRowId(row), sheet: row.sheet, row: row.row, roll: row.roll, name: row.name, batch: row.batch, message })

function buildNameIndex(entries, describe) {
  const primary = new Map(), fallback = new Map()
  for (const entry of entries) {
    const name = describe(entry)
    const candidate = { entry, name }
    for (const [index, keys] of [[primary, primaryNameKeys(name)], [fallback, fallbackNameKeys(name)]]) {
      for (const id of keys) {
        if (!index.has(id)) index.set(id, [])
        index.get(id).push(candidate)
      }
    }
  }
  return { primary, fallback }
}

function relatedNames(index, subject, photoFirst = false, includeFallback = false) {
  const matches = new Map()
  const collect = (lookup, keys, useFallback) => {
    for (const candidate of new Set(keys.flatMap((id) => lookup.get(id) || []))) {
      if (matches.has(candidate.entry)) continue
      const [student, photo] = photoFirst ? [candidate.name, subject] : [subject, candidate.name]
      const result = comparePortraitNames(student, photo, useFallback)
      if (result) matches.set(candidate.entry, { entry: candidate.entry, ...result })
    }
  }
  collect(index.primary, primaryNameKeys(subject), false)
  if (includeFallback || ![...matches.values()].some(({ confidence }) => confidence >= MINIMUM_AUTOMATIC_CONFIDENCE)) {
    collect(index.fallback, fallbackNameKeys(subject), true)
  }
  return [...matches.values()]
}

function matchesAnotherStudent(index, asset, student, confidence) {
  return relatedNames(index, filePortraitName(asset), true, confidence < 94)
    .some((match) => match.entry !== student && match.confidence >= MINIMUM_AUTOMATIC_CONFIDENCE)
}

function reviewIssue(row, candidates, message) {
  const shortlist = candidates.slice(0, 25)
  return {
    ...issue(row, message),
    review: {
      rowId: studentRowId(row),
      choices: describeFiles(shortlist.map(({ asset }) => asset)).map((choice, i) => {
        const { confidence, reason } = shortlist[i]
        return { ...choice, confidence, reason }
      }),
    },
  }
}

export function planPortraits(rows, sources, photoChoices, identityRows = rows) {
  const rowsByBatch = new Map()
  // The portrait may still belong to an excluded student. Keep all names in the ambiguity check.
  for (const row of identityRows) {
    const batch = key(row.batch)
    if (!rowsByBatch.has(batch)) rowsByBatch.set(batch, [])
    rowsByBatch.get(batch).push(row)
  }
  const indexes = new Map(sources.map(({ batch, assets }) => {
    const photos = assets.filter((asset) => imagePattern.test(asset.name))
    const batchRows = rowsByBatch.get(key(batch)) || []
    const nameCounts = new Map()
    for (const row of batchRows) {
      const name = studentNameKey(row.name)
      nameCounts.set(name, (nameCounts.get(name) || 0) + 1)
    }
    return [key(batch), {
      photos, nameCounts, files: assetsIndex(photos),
      byId: new Map(photos.map((asset) => [assetChoiceId(asset), asset])),
      names: assetsIndex(photos, (asset) => [studentNameKey(photoName(asset))]),
      photoParts: buildNameIndex(photos, filePortraitName), rowParts: buildNameIndex(batchRows, studentPortraitName),
    }]
  }))

  const issues = []
  const portraits = new Map()
  const claimed = new Map()
  for (const row of rows) {
    const index = indexes.get(key(row.batch))
    const exactName = studentNameKey(row.name)
    const exact = (row.photoFile ? index.files.get(key(row.photoFile.replace(/\\/g, '/'))) : index.names.get(exactName)) || []
    const approximate = !row.photoFile && !exact.length
    const candidates = approximate
      ? relatedNames(index.photoParts, studentPortraitName(row)).map(({ entry, ...match }) => ({ asset: entry, ...match }))
        .sort((a, b) => b.confidence - a.confidence || a.asset.path.localeCompare(b.asset.path))
      : exact.map((asset) => ({ asset }))
    const savedChoice = photoChoices.get(studentRowId(row))
    const best = candidates[0]
    const eligible = approximate && best?.confidence >= MINIMUM_AUTOMATIC_CONFIDENCE
      ? candidates.filter(({ confidence }) => confidence >= MINIMUM_AUTOMATIC_CONFIDENCE)
      : candidates
    let problem
    if (savedChoice && !index.byId.has(savedChoice)) {
      problem = 'The selected portrait changed or is no longer in this batch folder. Choose it again.'
    } else if (!savedChoice) {
      if (!best) {
        problem = row.photoFile ? 'The Photo File value was not found in this batch folder.'
          : 'No clear name match in this batch folder. Choose the correct portrait if it is present.'
      } else if (eligible.length > 1 || (!row.photoFile && index.nameCounts.get(exactName) > 1)) {
        problem = 'More than one student or portrait fits this name. Choose the correct portrait.'
      } else if (approximate && best.confidence < MINIMUM_AUTOMATIC_CONFIDENCE) {
        problem = best.reason + ' Choose the portrait if you can confirm it belongs to this student.'
      } else if (approximate && matchesAnotherStudent(index.rowParts, best.asset, row, best.confidence)) {
        problem = 'This photo name also fits another student in this batch. Choose the correct portrait.'
      }
    }
    if (problem) {
      issues.push(reviewIssue(row, candidates, problem))
      continue
    }

    const portrait = savedChoice ? index.byId.get(savedChoice) : best.asset
    const match = savedChoice ? 'reviewed' : approximate ? 'similar name' : row.photoFile ? 'explicit filename' : 'exact full name'
    portraits.set(row, { portrait, match, ...(match === 'similar name' && { confidence: best.confidence, reason: best.reason }) })
    const assetId = portrait.source === 'drive' ? portrait.id : portrait
    if (!claimed.has(assetId)) claimed.set(assetId, [])
    claimed.get(assetId).push({ row, candidates })
  }
  for (const claims of claimed.values()) {
    if (claims.length < 2) continue
    claims.forEach(({ row, candidates }, index) => {
      const other = claims[index === 0 ? 1 : 0].row
      portraits.delete(row)
      issues.push(reviewIssue(row, candidates, 'The same portrait file is selected for another row at ' + other.sheet + ', row ' + other.row + '. Choose distinct portraits.'))
    })
  }
  const matches = rows.flatMap((row, index) => {
    const planned = portraits.get(row)
    if (planned?.match !== 'similar name') return []
    return [{
      ...issue(row, planned.reason), page: index + 1,
      photo: planned.portrait.path, photoId: assetChoiceId(planned.portrait), confidence: planned.confidence,
    }]
  })
  const reviewBatches = new Set([...issues, ...matches].map(({ batch }) => key(batch)))
  const reviewFiles = new Map([...reviewBatches].map((batch) => [batch,
    describeFiles(indexes.get(batch).photos).sort((a, b) => a.label.localeCompare(b.label)),
  ]))
  return { portraits, issues, matches, reviewFiles }
}
