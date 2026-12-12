export function proofChanges(entries, preview = []) {
  const changes = new Map()
  function record(change) {
    const key = change.page + ':' + change.target
    if (change.value === null) changes.delete(key)
    else changes.set(key, change)
  }
  for (const { data } of entries) {
    if (data.type === 'edit') record({ page: data.page, target: data.field, value: data.value })
    if (data.type === 'patch') data.changes.forEach(record)
  }
  preview.forEach(record)
  return [...changes.values()]
}

export function selectedPages(value, current, lastPage) {
  if (!value.trim()) return [current]
  const pages = new Set()
  for (const part of value.split(',')) {
    const match = /^\s*(\d{1,3})(?:\s*-\s*(\d{1,3}))?\s*$/.exec(part)
    const from = Number(match?.[1]), to = Number(match?.[2] || match?.[1])
    if (!from || from > to || to > lastPage) throw new Error('Enter page numbers or ranges inside this PDF.')
    for (let page = from; page <= to; page++) pages.add(page)
  }
  return [...pages].sort((left, right) => left - right)
}
