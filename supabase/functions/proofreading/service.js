const bucket = 'studio-proof-private'
const MiB = 1024 ** 2
const publicActions = new Set([
  'tasks', 'create', 'snapshot', 'publish', 'invite', 'invites', 'revoke',
  'claim', 'heartbeat', 'release', 'entries', 'event', 'handoff', 'part_read',
  'download_start', 'download_saved', 'finish',
  'patch', 'asset_start', 'asset_publish', 'asset_read',
  'revision_current', 'revision_start', 'revision_publish', 'revision_read', 'revision_note',
  'revision_pending', 'revision_discard',
])

class RequestError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

async function readBounded(request, limit) {
  const length = Number(request.headers.get('content-length'))
  if (length > limit) throw new RequestError(413, 'This request is too large.')
  const reader = request.body?.getReader()
  const chunks = []
  let total = 0
  if (reader) {
    try {
      let chunk = await reader.read()
      while (!chunk.done) {
        total += chunk.value.length
        if (total > limit) {
          await reader.cancel()
          throw new RequestError(413, 'This request is too large.')
        }
        chunks.push(chunk.value)
        chunk = await reader.read()
      }
    } finally {
      reader.releaseLock()
    }
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

async function digest(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function createProofHandler({ url, key, origins, fetcher = fetch }) {
  const originSet = new Set(origins)
  const service = { apikey: key, Authorization: 'Bearer ' + key }
  const objectUrl = (path) => url + '/storage/v1/object/' + bucket + '/' + path
  const fetchService = (path, options = {}) => fetcher(url + path, {
    ...options, headers: { ...service, ...options.headers },
  })

  async function command(action, context, data) {
    if (action === 'handoff') action = 'revision_handoff'
    const rpc = action.startsWith('revision_') ? 'studio_proof_revision'
      : action === 'patch' || action.startsWith('asset_') ? 'studio_proof_edit' : 'studio_proof_command'
    const response = await fetchService('/rest/v1/rpc/' + rpc, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_action: action, p_owner: context.owner ?? null, p_task: context.task ?? null,
        p_invite: context.invite ?? null, p_window: context.window ?? null, p_data: data ?? {},
      }),
    })
    if (response.ok) return response.json()
    const problem = await response.json().catch(() => ({}))
    if (/^PT4[0-9]{2}$/.test(problem.code ?? '')) {
      throw new RequestError(Number(problem.code.slice(2)), problem.message)
    }
    if (problem.code === '23505') throw new RequestError(409, 'The Free pilot already has an active proof.')
    if (/^(22|23)/.test(problem.code ?? '')) throw new RequestError(400, 'Invalid proofreading request.')
    throw new RequestError(503, 'The proofreading backend is unavailable. Check the pilot setup and retry.')
  }

  async function ownerFor(request) {
    const authorization = request.headers.get('authorization')
    if (!authorization?.startsWith('Bearer ')) return undefined
    const response = await fetchService('/auth/v1/user', { headers: { Authorization: authorization } })
    if (!response.ok) throw new RequestError(401, 'Sign in as the proofreading owner again.')
    return (await response.json()).id
  }

  async function removeParts(paths, message) {
    if (!paths?.length) return
    const removed = await fetchService('/storage/v1/object/' + bucket, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefixes: paths }),
    })
    if (!removed.ok) throw new RequestError(503, message)
  }

  async function upload(request, context, kind, part, asset, revision) {
    if (!context.owner && !asset) throw new RequestError(403, 'Only the owner can upload these files.')
    const bytes = await readBounded(request, MiB)
    const info = { kind, part, id: asset, revision, size: bytes.length, digest: await digest(bytes), ...context.session }
    const actions = revision ? ['revision_begin_part','revision_ack_part','revision_fail_part']
      : asset ? ['asset_begin_part','asset_ack_part','asset_fail_part'] : ['part_begin','part_ack','part_failed']
    const [begin, ack, failed] = actions
    const reserved = await command(begin, context, info)
    if (reserved.ready) return { digest: info.digest }
    info.lease = reserved.lease
    try {
      const stored = await fetcher(objectUrl(reserved.path), {
        method: 'POST',
        headers: { ...service, 'Content-Type': 'application/octet-stream', 'x-upsert': 'false' },
        body: bytes,
      })
      if (!stored.ok) {
        const prior = await fetcher(objectUrl(reserved.path), { headers: service })
        if (!prior.ok || await digest(new Uint8Array(await prior.arrayBuffer())) !== info.digest) {
          throw new RequestError(503, 'The file part could not be saved. Retry the upload.')
        }
      }
      await command(ack, context, info)
      return { digest: info.digest }
    } catch (error) {
      await command(failed, context, info).catch(() => {})
      throw error
    }
  }

  return async function handle(request) {
    const origin = request.headers.get('origin')
    const headers = new Headers({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Studio-Proof-Api': '3',
      'Vary': 'Origin',
    })
    if (origin && !originSet.has(origin)) return new Response(null, { status: 403, headers })
    if (origin) headers.set('Access-Control-Allow-Origin', origin)
    headers.set('Access-Control-Allow-Headers', 'apikey, authorization, content-type, x-proof-upload')
    headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS')
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
    const jsonHeaders = { ...Object.fromEntries(headers), 'Content-Type': 'application/json; charset=utf-8' }
    try {
      if (request.method !== 'POST') throw new RequestError(405, 'Use POST to open the proof.')
      const owner = await ownerFor(request)
      const uploadPath = request.headers.get('x-proof-upload')
      if (uploadPath) {
        const match = /^([a-f0-9-]{36})\/(pdf|manifest|workbook|assets\/([a-f0-9-]{36}))\/(\d{1,3})$/.exec(uploadPath)
        const revised = /^([a-f0-9-]{36})\/revisions\/([a-f0-9-]{36})\/(pdf|manifest)\/(\d{1,3})$/.exec(uploadPath)
        if (revised) {
          const [, task, revision, kind, part] = revised
          return Response.json(await upload(request, { owner, task }, kind, Number(part), undefined, revision),
            { headers: jsonHeaders })
        }
        if (!match) throw new RequestError(400, 'Invalid upload part.')
        const [, task, kind, asset, part] = match
        const guest = /^Proof ([a-f0-9]{64}):([a-f0-9]{64}):([a-f0-9-]{36}):([a-f0-9]{64})$/.exec(request.headers.get('authorization') ?? '')
        const [, invite, window, epoch, client] = guest ?? []
        const result = await upload(request, { owner, task, invite, window, session: { epoch, client } }, kind, Number(part), asset)
        return Response.json(result, { headers: jsonHeaders })
      }
      let input
      try { input = JSON.parse(new TextDecoder().decode(await readBounded(request, 65536))) }
      catch (error) {
        if (error instanceof RequestError) throw error
        throw new RequestError(400, 'Invalid proofreading request.')
      }
      if (!input || !publicActions.has(input.action)) throw new RequestError(400, 'Unknown proofreading action.')
      const context = { owner, task: input.task, invite: input.invite, window: input.window }
      const result = await command(input.action, context, input.data)
      if (['part_read','asset_read','revision_read'].includes(input.action)) {
        const file = await fetcher(objectUrl(result.path), { headers: service })
        if (!file.ok) throw new RequestError(503, 'This file part could not be loaded. Try again.')
        headers.set('Content-Type', 'application/octet-stream')
        headers.set('X-Content-Sha256', result.digest)
        headers.set('Access-Control-Expose-Headers', 'X-Content-Sha256')
        return new Response(file.body, { headers })
      }
      if (input.action === 'snapshot' || input.action === 'claim') {
        result.editing = 2
        result.revisions = true
      }
      if (input.action === 'finish' && result.status === 'cleaning') {
        await removeParts(result.paths, 'Cleanup is incomplete. Resume cleanup from the task list.')
        return Response.json(await command('cleanup_done', context), { headers: jsonHeaders })
      }
      if (input.action === 'revision_discard') {
        await removeParts(result.paths, 'The earlier upload could not be removed. Retry publishing.')
        return Response.json(await command('revision_discard_done', context, input.data), { headers: jsonHeaders })
      }
      return Response.json(result, { headers: jsonHeaders })
    } catch (error) {
      return Response.json({ message: error instanceof RequestError ? error.message : 'The proofreading request failed. Retry shortly.' },
        { status: error instanceof RequestError ? error.status : 503, headers: jsonHeaders })
    }
  }
}
