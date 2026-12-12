import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'

export async function waitForProofOwner({ url, key, authPort = 5175 }) {
  const nonce = randomBytes(24).toString('hex')
  const challenge = randomBytes(24).toString('hex')
  const localOrigin = 'http://127.0.0.1:' + authPort
  const remote = new URL(url)
  if (remote.protocol !== 'https:' || !remote.hostname.endsWith('.supabase.co')) {
    throw new Error('Use the hosted Supabase pilot URL.')
  }
  const html = `<!doctype html><html lang="en"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Proofreading pilot test sign-in</title>
  <main><h1>Proofreading pilot test sign-in</h1>
  <p>Use the Studio owner account. Your password goes directly to Supabase. The local test receives a temporary access token.</p>
  <form><p><label>Email <input type="email" name="email" required autocomplete="username"></label></p>
  <p><label>Password <input type="password" name="password" required autocomplete="current-password"></label></p>
  <button>Authorize the synthetic test</button></form><p role="status"></p></main>
  <script nonce="${nonce}">
    const endpoint = ${JSON.stringify(remote.origin)};
    const key = ${JSON.stringify(key).replaceAll('<','\\u003c')};
    const challenge = ${JSON.stringify(challenge)};
    const form = document.querySelector('form');
    const status = document.querySelector('[role=status]');
    form.onsubmit = async (event) => {
      event.preventDefault();
      form.querySelector('button').disabled = true;
      status.textContent = 'Checking owner access…';
      let values = null;
      try {
        values = Object.fromEntries(new FormData(form));
        const auth = await fetch(endpoint + '/auth/v1/token?grant_type=password', {
          method: 'POST', headers: { apikey: key, 'content-type': 'application/json' },
          body: JSON.stringify(values),
        });
        form.elements.password.value = '';
        values = null;
        if (!auth.ok) throw new Error('Supabase rejected the sign-in. Check your owner email and password.');
        const session = await auth.json();
        const accepted = await fetch('/session', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ challenge, token: session.access_token, expiresAt: session.expires_at }),
        });
        const response = await accepted.json();
        if (!accepted.ok) throw new Error(response.message);
        form.hidden = true;
        status.textContent = 'Owner session accepted. The synthetic test can start. You can close this tab.';
      } catch (error) {
        status.textContent = error.message;
      } finally { values = null; form.querySelector('button').disabled = false }
    }
  </script></html>`
  let accepted = false
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    const json = (status, data) => {
      response.writeHead(status, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(data))
    }
    if (request.method === 'GET' && request.url === '/' + challenge && !accepted) {
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; script-src 'nonce-" + nonce + "'; connect-src 'self' " +
          remote.origin + "; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      })
      response.end(html)
      return
    }
    if (request.method !== 'POST' || request.url !== '/session' || request.headers.origin !== localOrigin || accepted) {
      json(404, { message: 'This test sign-in request is unavailable.' })
      return
    }
    try {
      let raw = ''
      for await (const chunk of request) {
        raw += chunk
        if (raw.length > 8192) {
          json(413, { message: 'This test sign-in request is too large.' })
          return
        }
      }
      const data = JSON.parse(raw)
      const received = Buffer.from(String(data.challenge ?? ''))
      if (received.length !== challenge.length || !timingSafeEqual(received, Buffer.from(challenge))
        || typeof data.token !== 'string' || !Number.isFinite(data.expiresAt) || data.expiresAt < Date.now() / 1000 + 900) {
        json(400, { message: 'The owner session was invalid or expires too soon.' })
        return
      }
      const headers = { apikey: key, Authorization: 'Bearer ' + data.token }
      const [profile, tasks] = await Promise.all([
        fetch(remote.origin + '/auth/v1/user', { headers, signal: AbortSignal.timeout(15000) }),
        fetch(remote.origin + '/functions/v1/proofreading', { method: 'POST', signal: AbortSignal.timeout(15000),
          headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'tasks' }) }),
      ])
      if (!profile.ok || !tasks.ok) {
        json(403, { message: 'This account is not the registered pilot owner.' })
        return
      }
      if ((await tasks.json()).some(({ status }) => status !== 'completed')) {
        json(409, { message: 'The pilot already has an active task. It was left untouched.' })
        return
      }
      if (accepted) {
        json(409, { message: 'The test already accepted an owner session.' })
        return
      }
      const user = await profile.json()
      accepted = true
      json(200, { ready: true })
      resolveSession({ access_token: data.token, expires_at: data.expiresAt, user: { id: user.id } })
    } catch {
      json(503, { message: 'The local test could not verify owner access. Try again.' })
    }
  })
  let resolveSession, rejectSession
  const session = new Promise((resolve, reject) => { resolveSession = resolve; rejectSession = reject })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(authPort, '127.0.0.1', resolve)
  })
  console.log('Owner sign-in for the synthetic hosted test: ' + localOrigin + '/' + challenge)
  const timeout = setTimeout(() => rejectSession(new Error('No owner sign-in was received for the hosted test.')), 20 * 60 * 1000)
  try { return await session }
  finally { clearTimeout(timeout); server.close() }
}
