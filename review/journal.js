let database

function openJournal() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('placement-studio-proofreading', 1)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('queue', { keyPath: 'id' }).createIndex('scope', 'scope')
      db.createObjectStore('drafts')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  }).catch((error) => {
    database = undefined
    throw error
  })
  return database
}

async function query(stores, mode, operation) {
  const db = await openJournal()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(stores, mode, { durability: 'strict' })
    transaction.onabort = () => reject(transaction.error || new Error('The browser could not save this change.'))
    const request = operation(transaction)
    transaction.oncomplete = () => resolve(request?.result)
  })
}

export function saveDraft(scope, draft) {
  return query(['drafts'], 'readwrite', (tx) => tx.objectStore('drafts').put(draft, scope))
}

export function readDraft(scope) {
  return query(['drafts'], 'readonly', (tx) => tx.objectStore('drafts').get(scope))
}

export function journalEntry(scope, action, data, draftScope, upload) {
  return query(['queue', 'drafts'], 'readwrite', (tx) => {
    if (draftScope) tx.objectStore('drafts').delete(draftScope)
    return tx.objectStore('queue').add({ scope, id: data.id, action, data, at: Date.now(), upload })
  })
}

export async function pendingEntries(scope) {
  const items = await query(['queue'], 'readonly', (tx) => tx.objectStore('queue').index('scope').getAll(scope))
  return items.sort((a, b) => a.at - b.at)
}

export function acknowledge(id) {
  return query(['queue'], 'readwrite', (tx) => tx.objectStore('queue').delete(id))
}

export function rebaseQueuedEntry(id, version) {
  return query(['queue'], 'readwrite', (tx) => {
    const store = tx.objectStore('queue')
    const request = store.get(id)
    request.onsuccess = () => {
      const entry = request.result
      if (entry) store.put({ ...entry, data: { ...entry.data, baseVersion: version } })
    }
    return request
  })
}

export function clearDraft(scope) {
  return query(['drafts'], 'readwrite', (tx) => tx.objectStore('drafts').delete(scope))
}
