import http from 'node:http'
import { readFileSync } from 'node:fs'
import { randomBytes, createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { gmailSendScope } from '../cloudflare/gmail.mjs'

const keys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))
export const gmailSetupRedirect = 'http://127.0.0.1:59078/callback'

export function gmailAuthorizationURL(client, { state, nonce, verifier, email }) {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  url.search = new URLSearchParams({ client_id: client.client_id, redirect_uri: gmailSetupRedirect,
    response_type: 'code', scope: `openid email ${gmailSendScope}`, access_type: 'offline',
    prompt: 'consent', login_hint: email, state, nonce, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url') }).toString()
  return url.href
}

export async function exchangeGmailGrant(client, { code, verifier, nonce, email }, fetcher = fetch, verificationKey = keys) {
  const response = await fetcher('https://oauth2.googleapis.com/token', {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: client.client_id, client_secret: client.client_secret,
      code, code_verifier: verifier, redirect_uri: gmailSetupRedirect, grant_type: 'authorization_code' }),
  })
  if (!response.ok) throw new Error('gmail_authorization_failed')
  const token = await response.json()
  const scopes = new Set((token.scope || '').split(' '))
  const allowed = new Set(['openid', 'email', 'https://www.googleapis.com/auth/userinfo.email', gmailSendScope])
  if (!token.refresh_token || !scopes.has(gmailSendScope) || [...scopes].some(scope => !allowed.has(scope))) {
    throw new Error('gmail_send_scope_required')
  }
  const { payload } = await jwtVerify(token.id_token, verificationKey, { algorithms: ['RS256'],
    issuer: ['https://accounts.google.com', 'accounts.google.com'], audience: client.client_id,
    requiredClaims: ['sub', 'email', 'email_verified', 'nonce', 'iat', 'exp'] })
  if (payload.email !== email || payload.email_verified !== true || payload.nonce !== nonce ||
      (payload.azp && payload.azp !== client.client_id)) throw new Error('unexpected_gmail_account')
  return { GMAIL_REFRESH_TOKEN: token.refresh_token, MAIL_FROM: email }
}

async function main() {
  const [clientPath, email] = process.argv.slice(2)
  if (!clientPath || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Usage: node scripts/setup_gmail.mjs <OAuth-client.json> <sender-email>')
  const client = JSON.parse(readFileSync(clientPath, 'utf8')).web
  if (!client?.client_id || !client.client_secret || client.project_id !== 'tanitani-online') throw new Error('Expected Tanitani web OAuth client')
  const state = randomBytes(32).toString('hex'), nonce = randomBytes(32).toString('hex'), verifier = randomBytes(32).toString('base64url')
  let busy = false, complete = false
  const server = http.createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'")
    if (request.headers.host !== '127.0.0.1:59078' || request.method !== 'GET') { response.writeHead(403).end(); return }
    const url = new URL(request.url, 'http://127.0.0.1:59078')
    if (url.pathname === '/done' && complete) {
      response.setHeader('Content-Type', 'text/plain; charset=utf-8')
      response.end('Taní-tani Gmail: kész.'); server.close(); return
    }
    if (url.pathname === '/setup' && !busy) {
      response.setHeader('Content-Type', 'text/html; charset=utf-8')
      const target = gmailAuthorizationURL(client, { state, nonce, verifier, email }).replaceAll('&', '&amp;')
      response.end(`<!doctype html><meta charset="utf-8"><title>Taní-tani Gmail</title><a href="${target}">Google – gmail.send</a>`)
      return
    }
    if (url.pathname !== '/callback' || url.searchParams.get('state') !== state || !url.searchParams.get('code') || busy) {
      response.writeHead(400).end('invalid_oauth_state'); return
    }
    busy = true
    try {
      const values = await exchangeGmailGrant(client, { code: url.searchParams.get('code'), verifier, nonce, email })
      await new Promise((resolve, reject) => {
        const child = spawn('npx', ['wrangler', 'versions', 'secret', 'bulk'], { stdio: ['pipe', 'inherit', 'inherit'] })
        child.stdin.end(JSON.stringify(values))
        child.on('error', reject)
        child.on('exit', code => code === 0 ? resolve() : reject(new Error('gmail_secret_storage_failed')))
      })
      complete = true
      response.writeHead(303, { Location: '/done' }).end()
      // Keep the confirmation page available, without retaining the grant in memory.
      console.log('Gmail grant stored as Cloudflare secrets; activate the new Worker version.')
    } catch {
      response.writeHead(503).end('gmail_setup_failed')
      console.error('Gmail setup failed; restart setup and authorize again. No credentials logged.')
    }
  })
  server.listen(59078, '127.0.0.1', () => console.log('Gmail setup: http://127.0.0.1:59078/setup'))
  server.on('error', error => { console.error(error.code); process.exitCode = 1 })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('Gmail setup could not start; check the client file, sender and port.'); process.exitCode = 1 })
}
