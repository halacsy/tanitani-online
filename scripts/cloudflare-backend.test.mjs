import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { seal, unseal, handleAuth, editorSession } from '../cloudflare/auth.mjs'
import { handleFeedback, notifyFeedback, retryNotifications, validateFeedback, escapeHtml } from '../cloudflare/feedback.mjs'
import { handleAdminAssets } from '../cloudflare/admin.mjs'
import { deploymentPlan } from './cloudflare_ci.mjs'

const origin = 'https://tanitani-online.tanitani-next.workers.dev'
const secret = 'test-session-key-not-a-production-secret'
const baseEnv = { PUBLIC_ORIGIN: origin, GITHUB_REPO: 'halacsy/tanitani-online',
  SESSION_SECRET: secret, GITHUB_CLIENT_ID: 'test-client', GITHUB_CLIENT_SECRET: 'test-client-secret' }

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

test('OAuth state is bound to a secure cookie and the configured CMS origin', async () => {
  const response = await handleAuth(new Request(`${origin}/auth?site_id=${new URL(origin).host}`), baseEnv)
  assert.equal(response.status, 302)
  assert.match(response.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/)
  const target = new URL(response.headers.get('location'))
  assert.equal(target.origin, 'https://github.com')
  assert.equal(target.searchParams.get('redirect_uri'), `${origin}/auth/callback`)
  assert(target.searchParams.get('state'))
  assert.equal((await handleAuth(new Request(`${origin}/auth?site_id=attacker.example`), baseEnv)).status, 403)
  let calls = 0
  const badCallback = await handleAuth(new Request(`${origin}/auth/callback?code=test&state=wrong`), baseEnv,
    async () => { calls++; throw new Error('Unexpected request') })
  assert.equal(badCallback.status, 400)
  assert.equal(calls, 0)
})

test('OAuth callback verifies repository write permission and uses a fixed postMessage origin', async () => {
  const state = await seal({ kind: 'oauth', nonce: 'test-state', expires: Date.now() + 60000 }, secret)
  const request = new Request(`${origin}/auth/callback?code=test-code&state=test-state`, {
    headers: { Cookie: `__Host-tanitani-oauth=${state}` },
  })
  const fetcher = async url => Response.json(url.includes('access_token')
    ? { access_token: 'test-token', expires_in: 28800 } : { permissions: { push: true } })
  const response = await handleAuth(request, baseEnv, fetcher)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.match(response.headers.get('set-cookie'), /__Host-tanitani-session=/)
  const body = await response.text()
  assert(body.includes('authorization:github:success:'))
  assert(body.includes('event.source !== window.opener'))
  assert(body.includes(`const origin = "${origin}"`))
  const denied = await handleAuth(request, baseEnv, async url => Response.json(url.includes('access_token')
    ? { access_token: 'test-token' } : { permissions: { push: false } }))
  assert.equal(denied.status, 403)
})

test('editor sessions recheck revoked repository access', async () => {
  const session = await seal({ kind: 'session', token: 'test-token', expires: Date.now() + 60000 }, secret)
  const request = new Request(`${origin}/admin/feedback`, { headers: { Cookie: `__Host-tanitani-session=${session}` } })
  assert(await editorSession(request, baseEnv, async () => Response.json({ permissions: { push: true } })))
  assert.equal(await editorSession(request, baseEnv, async () => Response.json({}, { status: 401 })), null)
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

test('failed email delivery stays queued and concurrent retries send only once', async () => {
  const store = database()
  store.db.prepare('INSERT INTO feedback(id,created_at,name,email,message,page) VALUES(?,?,?,?,?,?)')
    .run('test-id', Date.now(), '', 'editor@example.invalid', 'Visszajelzés', origin)
  let sends = 0
  const env = { ...baseEnv, FEEDBACK_DB: store, MAIL_TO: '["editor@example.invalid"]', MAIL_FROM: 'test@example.invalid',
    EMAIL: { async send() { sends++; throw new Error('Temporary provider failure') } } }
  assert.equal(await notifyFeedback(env, 'test-id'), false)
  assert.equal(store.db.prepare('SELECT notification_status AS s FROM feedback').get().s, 'pending')
  env.EMAIL.send = async message => { sends++; assert.equal(message.replyTo, 'editor@example.invalid') }
  await Promise.all([notifyFeedback(env, 'test-id'), notifyFeedback(env, 'test-id')])
  assert.equal(sends, 2)
  assert.equal(store.db.prepare('SELECT notification_status AS s FROM feedback').get().s, 'sent')
  await retryNotifications(env)
  assert.equal(sends, 2)
  store.db.close()
})

test('public inbox requests never read feedback records', async () => {
  const response = await handleFeedback(new Request(`${origin}/admin/feedback`), baseEnv, {})
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert((await response.text()).includes('/auth?returnTo=/admin/feedback'))
})

test('Cloudflare CMS config keeps editorial workflow and selects its own OAuth and preview status', async () => {
  const env = { ...baseEnv, ASSETS: { fetch: async () => new Response(readFileSync('public/admin/config.yml', 'utf8')) } }
  const response = await handleAdminAssets(new Request(`${origin}/admin/config.yml`), env)
  const body = await response.text()
  assert(body.includes(`base_url: ${origin}`))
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
