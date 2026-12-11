import { key, studentNameKey, studentRowId } from './workbook.js'

const imagePattern = /\.(png|jpe?g|webp)$/i
const photoName = (asset) => asset.name.replace(imagePattern, '')
const assetKeys = (asset) => [asset.path, asset.name, photoName(asset)].map(key)
export const MINIMUM_AUTOMATIC_CONFIDENCE = 86

export function assetsIndex(entries, keysFor = assetKeys) {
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

export const issue = (row, message) => ({ rowId: studentRowId(row), sheet: row.sheet, row: row.row, roll: row.roll, name: row.name, batch: row.batch, message })
const portraitChoiceId = (asset) => asset.source === 'drive'
  ? JSON.stringify(['drive', asset.id, asset.version])
  : JSON.stringify(['local', asset.path, asset.file.size, asset.file.lastModified])

function nameParts(name) {
  const parts = key(name).normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC').match(/[\p{L}\p{M}\p{N}]+/gu) || []
  if (parts.some((part) => !/\p{L}/u.test(part))) return []
  return parts.filter((part) => part.length > 1).length >= 2 ? parts : []
}

function compareParts(first, second) {
  if (first.join(' ') === second.join(' ')) {
    return { confidence: 96, reason: 'The name parts are the same after allowing for accents or punctuation.' }
  }
  const sameEnds = first[0] === second[0] && first.at(-1) === second.at(-1)
    && first[0].length > 1 && first.at(-1).length > 1
  if (sameEnds && first.length !== second.length) {
    const [shorter, longer] = first.length < second.length ? [first, second] : [second, first]
    let next = 1
    for (const part of longer.slice(1, -1)) {
      if (next < shorter.length - 1 && part === shorter[next]) next++
    }
    if (next === shorter.length - 1) {
      const difference = longer.length - shorter.length
      return {
        confidence: Math.max(75, 96 - difference * 4),
        reason: first.length > second.length
          ? 'First and last names match. The photo filename leaves out a middle name or initial.'
          : 'First and last names match. The photo filename adds a middle name or initial.',
      }
    }
  }
  if (sameEnds && first.length === second.length) {
    const differences = first.slice(1, -1).flatMap((part, i) => part === second[i + 1] ? [] : [[part, second[i + 1]]])
    if (differences.length && differences.every(([a, b]) => a[0] === b[0] && Math.min(a.length, b.length) === 1)) {
      return { confidence: Math.max(75, 92 - differences.length * 3), reason: 'First and last names match. A middle initial matches a full middle name.' }
    }
  }
  if ([...first].sort().join(' ') === [...second].sort().join(' ')) {
    return { confidence: 82, reason: 'The same name parts appear in a different order.' }
  }
  return undefined
}

function partKeys(parts) {
  return [JSON.stringify(['ends', parts[0], parts.at(-1)]), JSON.stringify(['parts', ...[...parts].sort()])]
}

function partIndex(entries, nameFor) {
  const index = new Map()
  for (const entry of entries) {
    const parts = nameParts(nameFor(entry))
    if (!parts.length) continue
    const match = { entry, parts }
    for (const id of partKeys(parts)) {
      if (!index.has(id)) index.set(id, [])
      index.get(id).push(match)
    }
  }
  return index
}

function* relatedNames(index, name) {
  const parts = nameParts(name)
  if (!parts.length) return
  const candidates = new Set(partKeys(parts).flatMap((id) => index.get(id) || []))
  for (const candidate of candidates) {
    const match = compareParts(parts, candidate.parts)
    if (match) yield { entry: candidate.entry, ...match }
  }
}

function matchesAnotherStudent(index, filename, student) {
  for (const { entry } of relatedNames(index, filename)) {
    if (entry !== student) return true
  }
  return false
}

function describeFiles(assets) {
  const paths = new Map()
  for (const asset of assets) paths.set(asset.path, (paths.get(asset.path) || 0) + 1)
  return assets.map((asset) => ({
    id: portraitChoiceId(asset),
    label: asset.path + (paths.get(asset.path) > 1 && asset.source === 'drive' ? ' · Drive ID ' + asset.id : ''),
  }))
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
      byId: new Map(photos.map((asset) => [portraitChoiceId(asset), asset])),
      names: assetsIndex(photos, (asset) => [studentNameKey(photoName(asset))]),
      photoParts: partIndex(photos, photoName), rowParts: partIndex(batchRows, (row) => row.name),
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
      ? [...relatedNames(index.photoParts, row.name)].map(({ entry, ...match }) => ({ asset: entry, ...match }))
        .sort((a, b) => b.confidence - a.confidence || a.asset.path.localeCompare(b.asset.path))
      : exact.map((asset) => ({ asset }))
    const savedChoice = photoChoices.get(studentRowId(row))
    const best = candidates[0]
    let problem
    if (savedChoice && !index.byId.has(savedChoice)) {
      problem = 'The selected portrait changed or is no longer in this batch folder. Choose it again.'
    } else if (!savedChoice) {
      if (!best) {
        problem = row.photoFile ? 'The Photo File value was not found in this batch folder.'
          : 'No clear name match in this batch folder. Choose the correct portrait if it is present.'
      } else if (candidates.length > 1 || (!row.photoFile && index.nameCounts.get(exactName) > 1)) {
        problem = 'More than one student or portrait fits this name. Choose the correct portrait.'
      } else if (approximate && best.confidence < MINIMUM_AUTOMATIC_CONFIDENCE) {
        problem = best.reason + ' Choose the portrait if you can confirm it belongs to this student.'
      } else if (approximate && matchesAnotherStudent(index.rowParts, photoName(best.asset), row)) {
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
      photo: planned.portrait.path, photoId: portraitChoiceId(planned.portrait), confidence: planned.confidence,
    }]
  })
  const reviewBatches = new Set([...issues, ...matches].map(({ batch }) => key(batch)))
  const reviewFiles = new Map([...reviewBatches].map((batch) => [batch,
    describeFiles(indexes.get(batch).photos).sort((a, b) => a.label.localeCompare(b.label)),
  ]))
  return { portraits, issues, matches, reviewFiles }
}
