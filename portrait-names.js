import { imageStem } from './image-assets.js'
import { key } from './workbook.js'

const copyEnding = /(?:\s*\(\d+\)|\s*[-_]\s*\d+|[\s_.-]+copy(?:\s+\d+)?)\s*$/iu
const courseEnding = /\s*\((MBA|PGDM)\)\s*$/iu
const fullPart = (part) => part.length > 1 && /\p{L}/u.test(part)

function nameParts(value) {
  const parts = key(value).normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC').match(/[\p{L}\p{M}\p{N}]+/gu) || []
  return parts.every((part) => /\p{L}/u.test(part)) ? parts : []
}

function describeName(value) {
  const parts = nameParts(value)
  return { parts, ordered: parts.join(' '), sorted: [...parts].sort().join(' ') }
}

export function studentPortraitName(row) {
  return { ...describeName(row.name), course: key(row.course).match(/\b(?:mba|pgdm)\b/u)?.[0] }
}

export function filePortraitName(asset) {
  const stem = imageStem(asset.name)
  let cleaned = stem
  let courseTag
  while (cleaned) {
    const course = cleaned.match(courseEnding)
    const next = imageStem(cleaned.replace(copyEnding, '').trimEnd())
    if (next !== cleaned) {
      cleaned = next
    } else if (course && !courseTag) {
      courseTag = key(course[1])
      cleaned = cleaned.slice(0, course.index)
    } else {
      break
    }
  }
  return { ...describeName(cleaned), courseTag, cleaned: cleaned !== stem }
}

const distinctFullParts = (parts, minimum = 2) => new Set(parts.filter((part) => fullPart(part) && part.length >= minimum)).size

export function primaryNameKeys({ parts, sorted }) {
  if (!parts.length) return []
  return [JSON.stringify(['parts', sorted]), JSON.stringify(['ends', parts[0], parts.at(-1)])]
}

export function fallbackNameKeys({ parts, sorted }) {
  if (!parts.length) return []
  const keys = [JSON.stringify(['partial', sorted])]
  if (parts[0].length >= 5) keys.push(JSON.stringify(['first', parts[0]]))
  for (let index = 0; index < parts.length; index++) {
    const remaining = [...parts.slice(0, index), ...parts.slice(index + 1)]
    if (distinctFullParts(remaining, 4)) keys.push(JSON.stringify(['one part differs', index, ...remaining]))
    if (distinctFullParts(remaining, 3) >= 2) keys.push(JSON.stringify(['partial', remaining.sort().join(' ')]))
  }
  return keys
}

function isSubset(shorter, longer) {
  let next = 0
  for (const part of longer) {
    if (part === shorter[next]) next++
  }
  return next === shorter.length
}

function initialMatches(a, b) {
  return a[0] === b[0] && Math.min(a.length, b.length) === 1
}

function singleLetterEdit(a, b) {
  if (!/^[a-z]+$/u.test(a) || !/^[a-z]+$/u.test(b) || Math.abs(a.length - b.length) > 1) return ''
  let index = 0
  while (a[index] === b[index] && index < a.length) index++
  if (a.length !== b.length) {
    const [shorter, longer] = a.length < b.length ? [a, b] : [b, a]
    if (shorter.slice(index) !== longer.slice(index + 1)) return ''
    const added = longer[index]
    const repeated = added === longer[index - 1] || added === longer[index + 1]
    const insideVowel = index > 0 && index < longer.length - 1 && /[aeiou]/u.test(added)
    return repeated || insideVowel ? 'repeat or internal vowel' : 'insert or remove'
  }
  if (a.slice(index + 1) === b.slice(index + 1)) return 'replace'
  if (a[index] === b[index + 1] && a[index + 1] === b[index] && a.slice(index + 2) === b.slice(index + 2)) return 'transpose'
  return ''
}

function compareOnePart(first, second) {
  const differences = first.map((part, index) => part === second[index] ? -1 : index).filter((index) => index >= 0)
  if (differences.length !== 1) return undefined
  const [index] = differences
  const a = first[index], b = second[index]
  const anchors = first.filter((_, i) => i !== index)
  const distinct = distinctFullParts(anchors, 4)
  if (!distinct) return undefined
  if (initialMatches(a, b)) {
    return { confidence: distinct >= 2 ? 88 : 82, reason: 'One name part is written as an initial.' }
  }
  if (distinct >= 2 && index === first.length - 1 && b.length >= 5 && a.startsWith(b) && a.length - b.length <= 3) {
    return { confidence: 88, reason: 'The other name parts match exactly. The filename ends partway through the last name.' }
  }
  const edit = Math.min(a.length, b.length) >= 5 && singleLetterEdit(a, b)
  if (edit) {
    const clear = distinct >= 2 || (edit === 'repeat or internal vowel' && distinctFullParts(anchors, 5) && Math.min(a.length, b.length) >= 6)
    return { confidence: clear ? 89 : 83, reason: 'One name part differs by a single letter edit.' }
  }
  return undefined
}

function comparePartialParts(first, second) {
  const [shorter, longer] = first.length < second.length ? [first, second] : [second, first]
  if (shorter.length === 1 && shorter[0].length >= 5 && shorter[0] === longer[0]) {
    return { confidence: 79, reason: 'Only the first name is available on one side.' }
  }
  if (longer.length - shorter.length === 1 && distinctFullParts(shorter, 3) >= 2
    && isSubset([...shorter].sort(), [...longer].sort())) {
    return { confidence: 84, reason: 'The names share complete parts, with one extra part on one side.' }
  }
  return undefined
}

export function comparePortraitNames(student, photo, fallback = false) {
  const first = student.parts, second = photo.parts
  if (photo.courseTag && photo.courseTag !== student.course) return undefined
  if (!first.length || !second.length) return undefined

  if (student.ordered === photo.ordered) {
    return { confidence: 96, reason: photo.cleaned
      ? 'The full name matches after removing filename labels such as a copy number, extension, or course tag.'
      : 'The name matches after allowing for accents or punctuation.' }
  }
  if (student.sorted === photo.sorted) {
    return { confidence: distinctFullParts(first) >= 2 ? 94 : 82, reason: 'The same name parts appear in a different order.' }
  }

  const sameEnds = first[0] === second[0] && first.at(-1) === second.at(-1)
    && fullPart(first[0]) && fullPart(first.at(-1)) && first.length >= 2 && second.length >= 2
  if (sameEnds && first.length !== second.length) {
    const [shorter, longer] = first.length < second.length ? [first, second] : [second, first]
    if (isSubset(shorter.slice(1, -1), longer.slice(1, -1))) {
      return {
        confidence: Math.max(75, 96 - (longer.length - shorter.length) * 4),
        reason: first.length > second.length
          ? 'First and last names match. The photo filename leaves out a middle name or initial.'
          : 'First and last names match. The photo filename adds a middle name or initial.',
      }
    }
  }
  if (sameEnds && first.length === second.length) {
    const differences = first.slice(1, -1).flatMap((part, i) => part === second[i + 1] ? [] : [[part, second[i + 1]]])
    if (differences.length && differences.every(([a, b]) => initialMatches(a, b))) {
      return { confidence: Math.max(75, 92 - differences.length * 3), reason: 'First and last names match. A middle initial matches a full middle name.' }
    }
  }
  if (!fallback) return undefined
  return first.length === second.length ? compareOnePart(first, second) : comparePartialParts(first, second)
}
