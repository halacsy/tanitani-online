import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { generateKeyPair, exportPKCS8, SignJWT } from 'jose'
import { handleGitHub, installationToken } from '../cloudflare/github.mjs'
import { seal, unseal, handleAuth, editorSession } from '../cloudflare/auth.mjs'
import { handleFeedback, notifyFeedback, retryNotifications, validateFeedback, escapeHtml } from '../cloudflare/feedback.mjs'
import { handleAdminAssets } from '../cloudflare/admin.mjs'
import { gmailRawMessage, gmailSendScope, sendGmail } from '../cloudflare/gmail.mjs'
import { gmailAuthorizationURL, exchangeGmailGrant, gmailSetupRedirect } from './setup_gmail.mjs'
import { deploymentPlan } from './cloudflare_ci.mjs'

const origin = 'https://tanitani-online.tanitani-next.workers.dev'
const secret = 'test-session-key-not-a-production-secret'
const baseEnv = { PUBLIC_ORIGIN: origin, GITHUB_REPO: 'halacsy/tanitani-online',
  SESSION_SECRET: secret, GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-client-secret',
  ADMIN_EMAILS: '["editor@example.invalid"]' }
const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true })
async function googleToken(overrides = {}, signingKey = privateKey) {
  return new SignJWT({ sub: 'test-editor', email: 'editor@example.invalid', email_verified: true,
    nonce: 'test-nonce', iss: 'https://accounts.google.com', aud: 'test-client',
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600, ...overrides })
    .setProtectedHeader({ alg: 'RS256' }).sign(signingKey)
}
async function editorRequest(path, options = {}, claims = {}) {
  const session = await seal({ kind: 'session', email: 'editor@example.invalid', sub: 'test-editor',
    sessionId: 'test-session', expires: Date.now() + 60000, ...claims }, secret)
  return new Request(`${origin}${path}`, { ...options, headers: {
    Cookie: `__Host-tanitani-session=${session}`, ...options.headers,
  } })
}
async function callbackRequest(stateOverrides = {}, queryState = 'test-state') {
  const state = await seal({ kind: 'oauth', state: 'test-state', nonce: 'test-nonce', verifier: 'test-verifier',
    returnTo: null, expires: Date.now() + 60000, ...stateOverrides }, secret)
  return new Request(`${origin}/auth/callback/?code=test-code&state=${queryState}`, {
    headers: { Cookie: `__Host-tanitani-oauth=${state}` },
  })
}

function database() {
  const db = new DatabaseSync(':memory:')
  db.exec(readFileSync('db/feedback-schema.sql', 'utf8'))
  return { db, prepare(sql) {
    const statement = db.prepare(sql)
    return { bind(...values) {
      return { first: async () => statement.get(...values) || null,
        run: async () => statement.run(...values), all: async () => ({ results: statement.all(...values) }) }
    }, all: async () => ({ results: statement.all() }) }
  } }
}

function submission(values = {}, headers = {}) {
  return new Request(`${origin}/__forms.html`, { method: 'POST', headers: {
    Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded', 'CF-Connecting-IP': '192.0.2.1', ...headers,
  }, body: new URLSearchParams({ 'form-name': 'visszajelzes', name: '',
    email: 'editor@example.invalid', message: 'Visszajelzés', page: `${origin}/cikkek`, ...values }) })
}

test('encrypted sessions reject tampering, expiry, and OAuth/session substitution', async () => {
  const sealed = await seal({ kind: 'session', token: 'test-token', expires: Date.now() + 60000 }, secret)
  assert(!sealed.includes('test-token'))
  assert.equal((await unseal(sealed, secret, 'session')).token, 'test-token')
  assert.equal(await unseal(sealed, secret, 'oauth'), null)
  assert.equal(await unseal(`a${sealed}`, secret, 'session'), null)
  assert.equal(await unseal(sealed, `${secret}-wrong`, 'session'), null)
  assert.equal(await unseal(await seal({ kind: 'session', expires: 1 }, secret), secret, 'session'), null)
})

test('Google authorization binds state, nonce and PKCE to an encrypted secure cookie', async () => {
  const response = await handleAuth(new Request(`${origin}/auth`), baseEnv)
  assert.equal(response.status, 302)
  const target = new URL(response.headers.get('Location'))
  assert.equal(target.origin, 'https://accounts.google.com')
  assert.equal(target.searchParams.get('scope'), 'openid email')
  assert.equal(target.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(target.searchParams.get('redirect_uri'), `${origin}/auth/callback/`)
  assert.match(response.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/)
  const state = await unseal(response.headers.get('set-cookie').split(';')[0].split('=')[1], secret, 'oauth')
  assert.equal(state.state, target.searchParams.get('state'))
  assert.equal(state.nonce, target.searchParams.get('nonce'))
  const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(state.verifier))).toString('base64url')
  assert.equal(challenge, target.searchParams.get('code_challenge'))
  let calls = 0
  const denied = await handleAuth(await callbackRequest({}, 'wrong'), baseEnv, async () => { calls++; throw Error('unexpected') }, publicKey)
  assert.equal(denied.status, 400)
  assert.equal(calls, 0)
  assert.equal((await handleAuth(new Request(`${origin}/auth?site_id=attacker.example`), baseEnv)).status, 403)
})

test('Google callback verifies signature, expiry, issuer, audience, nonce, verified email and exact allowlist', async () => {
  const other = await generateKeyPair('RS256')
  const invalid = [
    { email: 'other@example.invalid' }, { email_verified: false }, { nonce: 'wrong' },
    { iss: 'https://attacker.example' }, { aud: 'other-client' }, { azp: 'other-client' }, { exp: 1 },
  ]
  for (const claims of invalid) {
    const response = await handleAuth(await callbackRequest(), baseEnv,
      async () => Response.json({ id_token: await googleToken(claims) }), publicKey)
    assert.equal(response.status, 403, JSON.stringify(claims))
    assert(!response.headers.get('set-cookie').includes('__Host-tanitani-session='))
  }
  const forged = await googleToken({}, other.privateKey)
  assert.equal((await handleAuth(await callbackRequest(), baseEnv, async () => Response.json({ id_token: forged }), publicKey)).status, 403)
  const fetcher = async (url, options) => {
    assert.equal(url, 'https://oauth2.googleapis.com/token')
    assert.equal(options.redirect, 'manual')
    assert.equal(options.body.get('code_verifier'), 'test-verifier')
    assert.equal(options.body.get('redirect_uri'), `${origin}/auth/callback/`)
    return Response.json({ id_token: await googleToken() })
  }
  const redirected = await handleAuth(await callbackRequest(), baseEnv, async () => new Response(null, { status: 302, headers: { Location: 'https://attacker.example' } }), publicKey)
  assert.equal(redirected.status, 403)
  const response = await handleAuth(await callbackRequest(), baseEnv, fetcher, publicKey)
  assert.equal(response.status, 200)
  const html = await response.text()
  assert(html.includes('event.source !== window.opener'))
  assert(html.includes(`const origin = "${origin}"`))
  const message = JSON.parse(html.match(/window.opener.postMessage\((.*), origin\);/)[1])
  const { token } = JSON.parse(message.slice('authorization:github:success:'.length))
  const session = await unseal(token, secret, 'cms')
  assert.equal(session.email, 'editor@example.invalid')
  assert.equal(session.sub, 'test-editor')
  assert(session.sessionId)
  assert(!session.token)
  const topLevel = await handleAuth(await callbackRequest({ returnTo: '/admin/' }), baseEnv, fetcher, publicKey)
  assert.equal(topLevel.status, 303)
  assert.equal(topLevel.headers.get('Location'), '/admin/')
})

test('editor sessions expire, check the allowlist on every request and ignore forged identity headers', async () => {
  assert(await editorSession(await editorRequest('/admin/'), baseEnv))
  assert.equal(await editorSession(await editorRequest('/admin/', {}, { expires: 1 }), baseEnv), null)
  assert.equal(await editorSession(await editorRequest('/admin/'), { ...baseEnv, ADMIN_EMAILS: '[]' }), null)
  assert.equal(await editorSession(new Request(`${origin}/admin/`, { headers: { 'Cf-Access-Authenticated-User-Email': 'editor@example.invalid' } }), baseEnv), null)
  assert.equal((await handleAuth(new Request(`${origin}/auth/session`), baseEnv)).status, 401)
  assert.equal((await handleAuth(await editorRequest('/auth/session'), baseEnv)).status, 200)
  const logout = await handleAuth(await editorRequest('/auth/logout'), baseEnv)
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/)
})

test('GitHub App issues short-lived credentials narrowed to this repository, never to the browser', async () => {
  const env = { ...baseEnv, GITHUB_APP_ID: '123', GITHUB_PRIVATE_KEY: await exportPKCS8(privateKey) }
  const calls = []
  const fetcher = async (url, options) => {
    calls.push({ url, options })
    return url.endsWith('/installation') ? Response.json({ id: 456 })
      : Response.json({ token: 'installation-secret', expires_at: new Date(Date.now() + 3600000).toISOString() })
  }
  assert.equal(await installationToken(env, fetcher), 'installation-secret')
  assert.equal(await installationToken(env, fetcher), 'installation-secret')
  assert.equal(calls.length, 2)
  assert.deepEqual(JSON.parse(calls[1].options.body).repositories, ['tanitani-online'])
  assert.equal(calls[0].options.redirect, 'manual')
})

test('GitHub proxy requires both Google session and its CMS token; confines paths, headers and pagination', async () => {
  const cms = await seal({ kind: 'cms', email: 'editor@example.invalid', sub: 'test-editor', sessionId: 'test-session', expires: Date.now() + 60000 }, secret)
  const env = { ...baseEnv, GITHUB_APP_ID: '124', GITHUB_PRIVATE_KEY: await exportPKCS8(privateKey) }
  const headers = { Authorization: `token ${cms}`, Origin: origin }
  const calls = []
  const fetcher = async (url, options) => {
    calls.push({ url, options })
    if (url.endsWith('/installation')) return Response.json({ id: 456 })
    if (url.endsWith('/access_tokens')) return Response.json({ token: 'installation-secret', expires_at: new Date(Date.now() + 3600000).toISOString() })
    return Response.json({ full_name: 'halacsy/tanitani-online' }, { headers: {
      Link: '<https://api.github.com/repos/halacsy/tanitani-online/pulls?page=2>; rel="next"', 'Set-Cookie': 'unexpected=value',
    } })
  }
  const call = async (path, options = {}, claims) => handleGitHub(await editorRequest(`/api/github${path}`, { headers, ...options }, claims), env, fetcher)
  assert.equal((await handleGitHub(new Request(`${origin}/api/github/user`, { headers }), env, fetcher)).status, 401)
  const user = await call('/user')
  assert.equal((await user.json()).email, 'editor@example.invalid')
  assert.equal(calls.length, 0)
  for (const path of ['/repos/other/private/git/refs', '/user/repos', '/repos/halacsy/tanitani-online/hooks', '/repos/halacsy/tanitani-online/git/refs/%2e%2e/secrets']) {
    assert.equal((await call(path)).status, 403, path)
  }
  assert.equal((await call('/repos/halacsy/tanitani-online', { headers: { ...headers, Origin: 'https://attacker.example' } })).status, 403)
  assert.equal((await call('/user', { headers: {} })).status, 401)
  assert.equal((await call('/user', {}, { email: 'other@example.invalid' })).status, 401)
  const otherIdentity = await seal({ kind: 'cms', email: 'editor@example.invalid', sub: 'other-editor', sessionId: 'test-session', expires: Date.now() + 60000 }, secret)
  assert.equal((await call('/user', { headers: { Authorization: `token ${otherIdentity}` } })).status, 401)
  const repo = await call('/repos/halacsy/tanitani-online')
  assert.equal(repo.status, 200)
  assert.equal((await repo.json()).permissions.push, true)
  assert(repo.headers.get('Link').startsWith(`<${origin}/api/github/repos/`))
  assert(!repo.headers.has('Set-Cookie'))
  assert.equal(calls.at(-1).options.headers.Authorization, 'Bearer installation-secret')
  assert(!JSON.stringify(calls.at(-1).options.headers).includes(cms))
  assert.equal(calls.at(-1).options.redirect, 'manual')
  const draft = await call('/repos/halacsy/tanitani-online/git/refs', { method: 'POST', headers, body: JSON.stringify({ ref: 'refs/heads/cms/cikkek/existing-slug', sha: 'test-sha' }) })
  assert.equal(draft.status, 200)
  assert.equal(calls.at(-1).options.method, 'POST')
  assert.equal((await new Response(calls.at(-1).options.body).json()).ref, 'refs/heads/cms/cikkek/existing-slug')
})

test('feedback validates limits and URL protocols without rendering submitted HTML', () => {
  assert(validateFeedback(new URLSearchParams({ email: 'editor@example.invalid', message: 'Visszajelzés' })))
  assert.equal(validateFeedback(new URLSearchParams({ email: 'bad', message: 'Visszajelzés' })), null)
  assert.equal(validateFeedback(new URLSearchParams({ email: 'editor@example.invalid', message: 'x'.repeat(10001) })), null)
  assert.equal(validateFeedback(new URLSearchParams({ email: 'editor@example.invalid', message: 'Visszajelzés', page: 'javascript:alert(1)' })), null)
  assert.equal(escapeHtml('<script>"&'), '&lt;script&gt;&quot;&amp;')
})

test('feedback is durable before success and rejects cross-site, honeypot, oversized, and excessive submissions', async () => {
  const store = database()
  const env = { ...baseEnv, FEEDBACK_DB: store }
  const work = []
  const ctx = { waitUntil: promise => work.push(promise) }
  assert.equal((await handleFeedback(submission({}, { Origin: 'https://attacker.example' }), env, ctx)).status, 403)
  assert.equal((await handleFeedback(submission({ 'bot-field': 'filled' }), env, ctx)).status, 202)
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM feedback').get().n, 0)
  assert.equal((await handleFeedback(submission({ message: 'x'.repeat(70000) }), env, ctx)).status, 413)
  for (let index = 0; index < 5; index++) assert.equal((await handleFeedback(submission(), env, ctx)).status, 201)
  assert.equal((await handleFeedback(submission(), env, ctx)).status, 429)
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM feedback').get().n, 5)
  assert(!JSON.stringify(store.db.prepare('SELECT * FROM feedback_rate_limits').all()).includes('192.0.2.1'))
  await Promise.all(work)
  store.db.close()
})

test('failed Gmail delivery stays queued and concurrent retries send only once', async () => {
  const store = database()
  store.db.prepare('INSERT INTO feedback(id,created_at,name,email,message,page) VALUES(?,?,?,?,?,?)')
    .run('test-id', Date.now(), '', 'editor@example.invalid', 'Visszajelzés', origin)
  let sends = 0, fail = true
  const env = { ...baseEnv, FEEDBACK_DB: store, MAIL_TO: '["editor@example.invalid","other@example.invalid"]',
    MAIL_FROM: 'test@example.invalid', GMAIL_REFRESH_TOKEN: 'test-refresh' }
  const fetcher = async (url, options) => {
    assert.equal(options.redirect, 'manual')
    if (url === 'https://oauth2.googleapis.com/token') {
      assert.equal(options.body.get('refresh_token'), 'test-refresh')
      return Response.json({ access_token: 'test-access' })
    }
    sends++
    assert.equal(url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send')
    assert.equal(options.headers.Authorization, 'Bearer test-access')
    const mime = Buffer.from(JSON.parse(options.body).raw, 'base64url').toString()
    assert.match(mime, /To: editor@example.invalid, other@example.invalid/)
    assert.match(mime, /Reply-To: editor@example.invalid/)
    return fail ? new Response(null, { status: 429 }) : Response.json({ id: 'gmail-message-id' })
  }
  assert.equal(await notifyFeedback(env, 'test-id', fetcher), false)
  assert.equal(store.db.prepare('SELECT notification_status AS s FROM feedback').get().s, 'pending')
  fail = false
  await Promise.all([notifyFeedback(env, 'test-id', fetcher), notifyFeedback(env, 'test-id', fetcher)])
  assert.equal(sends, 2)
  assert.equal(store.db.prepare('SELECT notification_status AS s FROM feedback').get().s, 'sent')
  await retryNotifications(env)
  assert.equal(sends, 2)
  store.db.close()
})

test('Gmail MIME preserves Hungarian text and rejects address and message-id header injection', () => {
  const message = { from: 'sender@example.invalid', to: ['editor@example.invalid'],
    replyTo: 'reply@example.invalid', subject: 'Taní-tani – Visszajelzés', text: 'Visszajelzés' }
  const mime = Buffer.from(gmailRawMessage(message, 'test-id'), 'base64url').toString()
  const [headers, body] = mime.split('\r\n\r\n')
  assert.equal(Buffer.from(body, 'base64').toString(), message.text)
  assert(headers.includes(Buffer.from(message.subject).toString('base64')))
  for (const value of ['sender@example.invalid\r\nBcc: attacker@example.invalid', 'sender@example.invalid,attacker@example.invalid']) {
    assert.throws(() => gmailRawMessage({ ...message, replyTo: value }, 'test-id'))
  }
  assert.throws(() => gmailRawMessage(message, 'bad\r\nId'))
})

test('Gmail rejects token and send errors, redirects and unconfirmed sends', async () => {
  const message = { from: 'sender@example.invalid', to: ['editor@example.invalid'],
    replyTo: 'reply@example.invalid', subject: 'Taní-tani', text: 'Visszajelzés' }
  for (const response of [new Response(null, { status: 401 }), Response.json({}),
    new Response(null, { status: 307, headers: { Location: 'https://attacker.example' } })]) {
    await assert.rejects(sendGmail({}, message, 'test-id', async () => response))
  }
  for (const response of [new Response(null, { status: 429 }), Response.json({}), new Response(null, { status: 307 })]) {
    await assert.rejects(sendGmail({}, message, 'test-id', async url => url.includes('/token')
      ? Response.json({ access_token: 'test-access' }) : response))
  }
})

test('Gmail authorization uses send-only scope, PKCE and verifies the exact sender identity', async () => {
  const client = { client_id: 'test-client', client_secret: 'test-client-secret' }
  const state = { state: 'test-state', nonce: 'test-nonce', verifier: 'test-verifier', email: 'editor@example.invalid' }
  const url = new URL(gmailAuthorizationURL(client, state))
  assert.equal(url.searchParams.get('scope'), `openid email ${gmailSendScope}`)
  assert.equal(url.searchParams.get('access_type'), 'offline')
  assert.equal(url.searchParams.get('state'), state.state)
  assert.equal(url.searchParams.get('nonce'), state.nonce)
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(url.searchParams.get('redirect_uri'), gmailSetupRedirect)
  const request = { ...state, code: 'test-code' }
  const token = { id_token: await googleToken(), scope: `openid email ${gmailSendScope}`, refresh_token: 'test-refresh' }
  const fetcher = async (_url, options) => {
    assert.equal(options.redirect, 'manual')
    assert.equal(options.body.get('code_verifier'), state.verifier)
    return Response.json(token)
  }
  assert.deepEqual(await exchangeGmailGrant(client, request, fetcher, publicKey),
    { GMAIL_REFRESH_TOKEN: 'test-refresh', MAIL_FROM: state.email })
  for (const claims of [{ email: 'other@example.invalid' }, { nonce: 'wrong' }, { email_verified: false }, { exp: 1 }]) {
    await assert.rejects(exchangeGmailGrant(client, request, async () => Response.json({ ...token, id_token: await googleToken(claims) }), publicKey))
  }
  for (const changes of [{ refresh_token: '' }, { scope: 'openid email' },
    { scope: `openid email ${gmailSendScope} https://www.googleapis.com/auth/gmail.readonly` }]) {
    await assert.rejects(exchangeGmailGrant(client, request, async () => Response.json({ ...token, ...changes }), publicKey))
  }
})

test('public inbox requests never read feedback records', async () => {
  const response = await handleFeedback(new Request(`${origin}/admin/feedback`), baseEnv, {})
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert((await response.text()).includes('/auth?returnTo=/admin/feedback'))
})

test('Cloudflare CMS config keeps editorial workflow and selects the server GitHub proxy', async () => {
  const env = { ...baseEnv, ASSETS: { fetch: async () => new Response(readFileSync('public/admin/config.yml', 'utf8')) } }
  const denied = await handleAdminAssets(new Request(`${origin}/admin/config.yml`), env)
  assert.equal(denied.status, 303)
  const response = await handleAdminAssets(await editorRequest('/admin/config.yml'), env)
  const body = await response.text()
  assert(body.includes(`base_url: ${origin}`))
  assert(body.includes(`api_root: ${origin}/api/github`))
  assert(body.includes('preview_context: cloudflare/tanitani-online'))
  assert(body.includes('publish_mode: editorial_workflow'))
  assert(!body.includes('api.netlify.com'))
  assert(readFileSync('public/admin/config.yml', 'utf8').includes('api.netlify.com'))
})

test('CMS branches produce isolated previews; only main promotes the live deployment', () => {
  assert.equal(deploymentPlan('main', origin).preview, false)
  const draft = deploymentPlan('cms/cikkek/arvizturo-tukorfurogep', origin)
  assert.equal(draft.preview, true)
  assert.notEqual(draft.url, origin)
  assert.equal(deploymentPlan('cms/cikkek/arvizturo-tukorfurogep', origin).url, draft.url)
  assert.notEqual(deploymentPlan('cms/cikkek/other', origin).url, draft.url)
  assert.match(draft.alias, /^branch-[a-f0-9]{16}$/)
})
