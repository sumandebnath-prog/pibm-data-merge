import { sha256 } from './sha256.js'

const folderMime = 'application/vnd.google-apps.folder'
const driveApi = 'https://www.googleapis.com/drive/v3/'
const driveMediaApi = 'https://www.googleapis.com/download/drive/v3/'
const allowedId = /^[A-Za-z0-9_-]+$/
const apiKey = import.meta.env.VITE_GOOGLE_DRIVE_API_KEY?.trim()

export function folderLink(input) {
  const url = new URL(input.trim())
  const id = url.pathname.match(/\/folders\/([A-Za-z0-9_-]+)\/?$/)?.[1]
    ?? (url.pathname === '/open' ? url.searchParams.get('id') : '')
  const resourceKey = url.searchParams.get('resourcekey') || ''
  if (url.protocol !== 'https:' || url.hostname !== 'drive.google.com' || !allowedId.test(id || '')
    || (resourceKey && !allowedId.test(resourceKey))) throw new Error('Paste a Google Drive folder link.')
  return { id, resourceKey }
}

async function driveRequest(path, resource, binary = false) {
  const url = new URL(path, binary ? driveMediaApi : driveApi)
  const headers = { 'X-Goog-Api-Key': apiKey }
  if (resource?.resourceKey) headers['X-Goog-Drive-Resource-Keys'] = resource.id + '/' + resource.resourceKey
  const useQueryKey = () => {
    delete headers['X-Goog-Api-Key']
    url.searchParams.set('key', apiKey)
  }
  // Public media without a resource key can use a simple GET without a CORS preflight.
  if (binary && !resource?.resourceKey) useQueryKey()
  for (let attempt = 0; attempt < 5; attempt++) {
    let response
    try {
      response = await fetch(url, { headers, cache: 'no-store', credentials: 'omit' })
    } catch (error) {
      if (!(error instanceof TypeError)) throw error
      if (attempt === 4) throw new Error(binary
        ? 'Drive listed this image, but the browser could not download it. Check download access or use a local folder.'
        : 'The browser could not reach Google Drive. Check the connection and folder link.')
      if (!resource?.resourceKey) useQueryKey()
    }
    if (response?.ok) {
      if (binary) {
        // A reset can happen after the headers arrive while the browser is reading the body.
        try { return await response.blob() } catch (error) {
          if (!(error instanceof TypeError) || attempt === 4) throw error
          response = undefined
        }
      } else {
        return response.json()
      }
    }
    const detail = await response?.json().catch(() => ({})) ?? {}
    const reason = detail.error?.details?.find((entry) => entry.reason)?.reason
      ?? detail.error?.errors?.[0]?.reason
    if (reason === 'API_KEY_HTTP_REFERRER_BLOCKED') {
      throw new Error('The Drive API key does not allow this website. Add this site to the key’s website restrictions in Google Cloud.')
    }
    if (['API_KEY_INVALID', 'API_KEY_SERVICE_BLOCKED', 'SERVICE_DISABLED', 'accessNotConfigured'].includes(reason)) {
      throw new Error('Check the configured API key and enable Google Drive API in its Google Cloud project.')
    }
    const temporary = !response || response.status === 429 || response.status >= 500 || ['userRateLimitExceeded', 'rateLimitExceeded'].includes(reason)
    if (!temporary || attempt === 4) throw new Error('Drive returned ' + response.status + (reason ? ' (' + reason + ')' : '') + '. Check that the folder and files open and download in an incognito window.')
    const retry = Number(response?.headers.get('Retry-After')) || 0
    await new Promise((resolve) => setTimeout(resolve, Math.max(retry * 1000, 600 * 2 ** attempt + Math.random() * 300)))
  }
}

export async function listDriveFolder(input) {
  if (!apiKey) throw new Error('Public Drive is not configured for this build. Set VITE_GOOGLE_DRIVE_API_KEY or use a local folder.')
  const root = folderLink(input)
  const params = new URLSearchParams({ fields: 'mimeType,capabilities(canListChildren)', supportsAllDrives: 'true' })
  const folder = await driveRequest('files/' + root.id + '?' + params, root)
  if (folder.mimeType !== folderMime || folder.capabilities?.canListChildren === false) {
    throw new Error('The link must point to a Google Drive folder anyone with the link can view.')
  }
  const seenFolders = new Set()
  const queue = [{ ...root, path: '' }]
  const files = []
  for (const parent of queue) {
    if (seenFolders.has(parent.id)) continue
    seenFolders.add(parent.id)
    let pageToken
    do {
      const options = new URLSearchParams({
        q: "'" + parent.id + "' in parents and trashed = false",
        pageSize: '100', fields: 'nextPageToken,incompleteSearch,files(id,name,mimeType,resourceKey,version,size,sha256Checksum,capabilities(canDownload))',
        supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
      })
      if (pageToken) options.set('pageToken', pageToken)
      const page = await driveRequest('files?' + options, parent)
      if (page.incompleteSearch) throw new Error('Drive returned an incomplete folder listing.')
      for (const item of page.files || []) {
        const entry = { ...item, path: parent.path + item.name, source: 'drive' }
        if (item.mimeType === folderMime) queue.push({ ...entry, path: entry.path + '/' })
        else if (item.mimeType !== 'application/vnd.google-apps.shortcut') files.push(entry)
      }
      pageToken = page.nextPageToken
    } while (pageToken)
  }
  return files
}

export async function readDriveFile(entry, byteLimit) {
  if (entry.capabilities?.canDownload === false) throw new Error('Google Drive disabled downloads for this asset.')
  const endpoint = 'files/' + entry.id
  const blob = await driveRequest(endpoint + '?alt=media&supportsAllDrives=true', entry, true)
  if (blob.size > byteLimit) throw new Error('Image exceeds 30 MiB.')
  const sourceHash = await sha256(await blob.arrayBuffer())
  const expected = entry.sha256Checksum?.toLowerCase()
  // A matching listed checksum proves the downloaded bytes match the indexed image.
  // Older entries without a checksum keep the version check.
  const unchanged = /^[a-f0-9]{64}$/.test(expected ?? '')
    ? sourceHash === expected
    : entry.version === (await driveRequest(endpoint + '?fields=version&supportsAllDrives=true', entry)).version
  if (!unchanged) throw new Error('This Drive file changed after indexing. Re-run with a stable folder.')
  return { blob, sourceHash }
}
