import { key, studentRowId } from './workbook.js'
import { assetChoiceId, assetsIndex, describeFiles, imagePattern, imageStem } from './image-assets.js'

// Verified brand names used in the logo library. Exact workbook names still take precedence.
const brandAliases = new Map([
  ['britannia industries', 'britannia'],
  ['ey global delivery services', 'ey gds'],
  ['justo', 'justo real'],
  ['kolte patil developer', 'kolte patil'],
  ['parag milk foods', 'parag milk'],
  ['wipro consumer care and lighting', 'wipro'],
])
const legalEndings = new Set(['pvt', 'private', 'ltd', 'limited', 'llp', 'llc', 'inc', 'incorporated', 'plc', 'corp', 'corporation'])
const filenameExtras = /(?:\s*\(\d+\)|[\s_.-]+(?:copy(?:\s+\d+)?|logo))\s*$/iu
const pathKey = (value) => key(value.replace(/\\/g, '/'))

function companyWords(value) {
  return key(value).replace(/&/g, ' and ').match(/[\p{L}\p{M}\p{N}]+/gu) || []
}

function companyName(value) {
  const words = companyWords(value)
  const label = words.join(' ')
  while (words.length > 1 && legalEndings.has(words.at(-1))) words.pop()
  return { label, core: words.join(' ') }
}

function logoName(filename) {
  const stem = imageStem(filename).trim()
  let cleaned = stem
  while (filenameExtras.test(cleaned)) cleaned = cleaned.replace(filenameExtras, '')
  return { ...companyName(cleaned), decorated: cleaned !== stem }
}

function abbreviations(core) {
  const words = core.split(' ')
  const keys = []
  // Keep a shared brand prefix. A standalone acronym can refer to unrelated companies.
  for (let split = 1; split <= words.length - 2; split++) {
    const tail = words.slice(split)
    if (words[0].length < 2 || tail.length > 6 || tail.some((word) => word.length < 2)) continue
    keys.push([...words.slice(0, split), tail.map((word) => word[0]).join('')].join(' '))
  }
  return keys
}

function preferredFiles(assets, names, label) {
  const sameLabel = assets.filter((asset) => names.get(asset).label === label)
  const candidates = sameLabel.length ? sameLabel : assets
  const clean = candidates.filter((asset) => !names.get(asset).decorated)
  return clean.length ? clean : candidates
}

export function planCompanyLogos(rows, assets, choices = new Map()) {
  const files = assets.filter((asset) => imagePattern.test(asset.name))
  const names = new Map(files.map((asset) => [asset, logoName(asset.name)]))
  const exact = assetsIndex(files)
  const canonical = assetsIndex(files, (asset) => [names.get(asset).core])
  const abbreviated = assetsIndex(files, (asset) => abbreviations(names.get(asset).core))
  const byId = new Map(files.map((asset) => [assetChoiceId(asset), asset]))
  const groups = new Map()
  const byRow = new Map()
  const claims = new Map()

  for (const row of rows) {
    const explicit = pathKey(row.logoFile || '')
    const id = JSON.stringify([key(row.company), explicit])
    let group = groups.get(id)
    if (!group) {
      const { core, label } = companyName(row.company)
      let candidates = exact.get(explicit || key(row.company)) || []
      let method = explicit ? 'explicit filename' : 'exact company name'
      if (!explicit && !candidates.length && core) {
        candidates = preferredFiles(canonical.get(core) || [], names, label)
        method = 'normalized company name'
        const alias = brandAliases.get(core)
        if (!candidates.length && alias) {
          candidates = preferredFiles(canonical.get(alias) || [], names, alias)
          method = 'known brand name'
        }
        if (!candidates.length) {
          const options = [...abbreviations(core).flatMap((term) => canonical.get(term) || []), ...(abbreviated.get(core) || [])]
          candidates = preferredFiles([...new Set(options)], names, label)
          method = 'company abbreviation'
        }
      }

      const saved = choices.get(id)
      const asset = saved ? byId.get(saved) : candidates.length === 1 ? candidates[0] : undefined
      let message
      if (saved && !asset) message = 'The selected logo changed or is no longer in this folder. Choose it again.'
      else if (candidates.length > 1 && !asset) message = 'Several logo files match. Choose the correct file for this company.'
      else if (!asset) message = explicit ? 'The Excel Logo File value “' + row.logoFile + '” was not found.'
        : 'Missing company logo for “' + row.company + '”. Choose it from the folder if it uses a different name.'
      group = { id, company: row.company, identity: core || key(row.company), rows: [], asset, method: saved ? 'reviewed' : method, candidates, message }
      groups.set(id, group)
      if (asset) {
        if (!claims.has(asset)) claims.set(asset, [])
        claims.get(asset).push(group)
      }
    }
    group.rows.push(row)
    byRow.set(row, group)
  }
  for (const [asset, owners] of claims) {
    if (new Set(owners.map(({ identity }) => identity)).size < 2) continue
    for (const group of owners) {
      const other = owners.find(({ identity }) => identity !== group.identity)
      group.message = 'The file “' + asset.path + '” also matches “' + other.company + '”. Choose the correct logo for this company.'
      group.asset = undefined
    }
  }
  return { byRow, groups, files }
}

export function companyLogoReview({ groups, files }, errors = new Map()) {
  const entries = []
  for (const group of groups.values()) {
    const { id, company, rows, asset, method, candidates } = group
    const message = group.message || errors.get(asset)
    if (!message && (method === 'exact company name' || method === 'explicit filename')) continue
    entries.push({
      id, company, count: rows.length, method, message, logo: asset?.path, selectedId: asset && assetChoiceId(asset),
      candidates: message ? candidates.slice(0, 20).map(assetChoiceId) : [],
      students: message ? rows.map(({ sheet, row, name, batch, roll }) => ({ rowId: studentRowId({ sheet, row }), sheet, row, name, batch, roll })) : [],
    })
  }
  entries.sort((a, b) => Number(Boolean(b.message)) - Number(Boolean(a.message)) || a.company.localeCompare(b.company))
  return { entries, files: entries.length ? describeFiles(files).sort((a, b) => a.label.localeCompare(b.label)) : [] }
}
