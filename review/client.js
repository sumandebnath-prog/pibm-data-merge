import { sha256 } from '../sha256.js'

export const partSize = 1024 ** 2
const endpoint = import.meta.env.VITE_SUPABASE_URL?.trim().replace(/\/$/, '')
const browserKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
const sessionKey = 'studio-proof-owner'
export const configured = Boolean(endpoint && browserKey?.startsWith('sb_publishable_'))

export function randomSecret() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (value) => value.toString(16).padStart(2, '0')).join('')
}

export class ProofError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

async function checked(response) {
  if (response.ok) return response
  const error = await response.json().catch(() => ({}))
  throw new ProofError(response.status, error.message || error.msg || error.error_description || 'Proofreading request failed.')
}

export function ownerSession() {
  return JSON.parse(sessionStorage.getItem(sessionKey) || 'null')
}

export function clearOwnerSession() {
  sessionStorage.removeItem(sessionKey)
}

async function authorize(method, values) {
  const response = await checked(await fetch(endpoint + '/auth/v1/token?grant_type=' + method, {
    method: 'POST',
    headers: { apikey: browserKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(values),
  }))
  const session = await response.json()
  sessionStorage.setItem(sessionKey, JSON.stringify(session))
  return session
}

export function signIn(email, password) {
  return authorize('password', { email, password })
}

let refreshing
async function ownerToken() {
  const session = ownerSession()
  if (!session) throw new ProofError(401, 'Sign in as the proofreading owner.')
  if (session.expires_at > Date.now() / 1000 + 60) return session.access_token
  refreshing ??= authorize('refresh_token', { refresh_token: session.refresh_token }).finally(() => { refreshing = undefined })
  return (await refreshing).access_token
}

async function send(context, request) {
  if (!configured) throw new Error('Configure the Supabase Free pilot in .env.local and restart Vite.')
  const headers = { apikey: browserKey, ...request.headers }
  if (context.owner) headers.Authorization = 'Bearer ' + await ownerToken()
  return checked(await fetch(endpoint + '/functions/v1/proofreading', { method: 'POST', ...request, headers }))
}

async function command(context, action, data, options = {}) {
  return send(context, {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action, task: context.task, invite: context.invite, window: context.window,
      data: { ...data, epoch: context.epoch, client: context.client },
    }),
    ...options,
  })
}

export async function proofCall(context, action, data, options) {
  return (await command(context, action, data, options)).json()
}

export async function uploadPart(context, kind, index, bytes) {
  const authorization = context.invite
    ? { Authorization: 'Proof ' + [context.invite, context.window, context.epoch, context.client].join(':') }
    : {}
  await send(context, {
    headers: { ...authorization, 'x-proof-upload': context.task + '/' + kind + '/' + index, 'Content-Type': 'application/octet-stream' },
    body: bytes,
  })
}

export async function getPart(context, kind, index, signal) {
  const asset = kind.startsWith('assets/')
  const revised = kind.startsWith('revisions/')
  const [, revision, fileKind] = revised ? kind.split('/') : []
  const data = revised ? { revision, kind: fileKind, part: index }
    : asset ? { id: kind.slice(7), part: index } : { kind, part: index }
  const action = revised ? 'revision_read' : asset ? 'asset_read' : 'part_read'
  const response = await command(context, action, data, { signal })
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (await sha256(bytes) !== response.headers.get('X-Content-Sha256')) throw new Error('A file part failed its checksum.')
  return bytes
}

export async function uploadProofAsset(context, { id, kind, cutout, digest, blob }) {
  await proofCall(context, 'asset_start', { id, kind, cutout, digest, size: blob.size })
  for (let offset = 0; offset < blob.size; offset += partSize) {
    await uploadPart(context, 'assets/' + id, offset / partSize, blob.slice(offset, offset + partSize))
  }
  await proofCall(context, 'asset_publish', { id })
}

export async function proofFile(context, kind, info) {
  const chunks = []
  for (let index = 0; index < Math.ceil(info.size / partSize); index++) {
    chunks.push(await getPart(context, kind, index))
  }
  const file = new Blob(chunks)
  if (file.size !== info.size || await sha256(await file.arrayBuffer()) !== info.digest) {
    throw new Error('The downloaded ' + kind + ' did not match the original checksum.')
  }
  return file
}

export function proofUrl(invite) {
  const url = new URL(import.meta.env.BASE_URL, location.origin)
  url.searchParams.set('proofreading', '1')
  if (invite) {
    url.searchParams.set('guest', '1')
    url.hash = 'invite=' + invite
  }
  return url
}

export async function openGuest(invite) {
  const inviteKey = (await sha256(new TextEncoder().encode(invite))).slice(0, 32)
  const windowKey = 'studio-proof-window:' + inviteKey
  const clientKey = 'studio-proof-client:' + inviteKey
  const client = localStorage.getItem(clientKey) || randomSecret()
  localStorage.setItem(clientKey, client)
  let windowId = sessionStorage.getItem(windowKey) || randomSecret()
  // Duplicated tabs can inherit sessionStorage. A live tab owns its browser lock.
  if (!navigator.locks) windowId = randomSecret()
  else {
    const reserve = (id) => new Promise((resolve) => {
      void navigator.locks.request('studio-proof-window:' + id, { ifAvailable: true }, (lock) => {
        resolve(Boolean(lock))
        if (lock) return new Promise((release) => window.addEventListener('pagehide', release, { once: true }))
      }).catch(() => resolve(false))
    })
    if (!await reserve(windowId)) {
      windowId = randomSecret()
      await reserve(windowId)
    }
  }
  sessionStorage.setItem(windowKey, windowId)
  return { invite, window: windowId, epoch: crypto.randomUUID(), client, inviteKey }
}
