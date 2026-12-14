import { randomBytes, randomUUID } from 'node:crypto'

const project = process.env.VITE_SUPABASE_URL?.trim()
const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
const origin = process.env.PAGES_ORIGIN?.trim()

if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(project ?? '') || !key?.startsWith('sb_publishable_')) {
  throw new Error('Configure the Supabase project URL and browser publishable key in the Pages environment.')
}
if (!origin || !origin.startsWith('https://') || new URL(origin).origin !== origin) {
  throw new Error('Use the HTTPS origin reported by GitHub Pages.')
}

const endpoint = new URL('/functions/v1/proofreading', project)
const { status, headers } = await fetch(endpoint, {
  method: 'OPTIONS',
  headers: {
    Origin: origin,
    'Access-Control-Request-Method': 'POST',
    'Access-Control-Request-Headers': 'apikey,authorization,content-type,x-proof-upload',
  },
  signal: AbortSignal.timeout(15000),
})
if (status !== 204 || headers.get('Access-Control-Allow-Origin') !== origin || headers.get('X-Studio-Proof-Api') !== '3') {
  throw new Error('Deploy proofreading API v3 and allow the exact Pages origin before enabling the workspace.')
}

const randomSecret = () => randomBytes(32).toString('hex')
const rejected = await fetch(endpoint, {
  method: 'POST',
  headers: { Origin: origin, apikey: key, 'Content-Type': 'application/json' },
  body: JSON.stringify({ action: 'claim', invite: randomSecret(), window: randomSecret(),
    data: { client: randomSecret(), epoch: randomUUID() } }),
  signal: AbortSignal.timeout(15000),
})
const rejection = await rejected.json().catch(() => null)
if (rejected.status !== 403 || rejection?.message !== 'This link is unavailable.') {
  throw new Error('The hosted proofreading function did not reject an invalid invitation as expected.')
}
console.log('Proofreading API v3 accepted the Pages origin and rejected an invalid invitation.')
