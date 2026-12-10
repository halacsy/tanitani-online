import { createRemoteJWKSet, jwtVerify } from 'jose'

const encoder = new TextEncoder()
const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))
const sessionCookie = '__Host-tanitani-session'
const stateCookie = '__Host-tanitani-oauth'

function encode(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}
function decode(value) {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0))
}
async function key(secret) {
  if (!secret || secret.length < 32) throw new Error('Missing session secret')
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(secret))
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt'])
}
export async function seal(value, secret) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(secret), encoder.encode(JSON.stringify(value)))
  return `${encode(iv)}.${encode(new Uint8Array(encrypted))}`
}
export async function unseal(value, secret, kind) {
  try {
    const [iv, encrypted] = value.split('.')
    const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(iv) }, await key(secret), decode(encrypted))
    const payload = JSON.parse(new TextDecoder().decode(bytes))
    return payload.kind === kind && payload.expires > Date.now() ? payload : null
  } catch { return null }
}
export function privateResponse(body, options = {}) {
  const headers = new Headers(options.headers)
  headers.set('Cache-Control', 'no-store')
  headers.set('X-Robots-Tag', 'noindex, nofollow')
  headers.set('Referrer-Policy', 'no-referrer')
  headers.set('X-Content-Type-Options', 'nosniff')
  return new Response(body, { ...options, headers })
}

function cookie(request, name) {
  return request.headers.get('cookie')?.split(';').map(value => value.trim())
    .find(value => value.startsWith(`${name}=`))?.slice(name.length + 1) || ''
}
function setCookie(name, value, maxAge) {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`
}
function allowedEmail(email, env) {
  try {
    const emails = JSON.parse(env.ADMIN_EMAILS)
    return typeof email === 'string' && Array.isArray(emails) && emails.includes(email.toLowerCase())
  }
  catch { return false }
}
export async function editorSession(request, env) {
  const session = await unseal(cookie(request, sessionCookie), env.SESSION_SECRET, 'session')
  return session && allowedEmail(session.email, env) ? session : null
}

async function cmsResponse(session, env, headers = new Headers()) {
  // This CMS token requires the same HttpOnly login session; it is never a GitHub credential.
  const token = await seal({ kind: 'cms', email: session.email, sub: session.sub,
    sessionId: session.sessionId, expires: session.expires }, env.SESSION_SECRET)
  const origin = new URL(env.PUBLIC_ORIGIN).origin
  const message = JSON.stringify(`authorization:github:success:${JSON.stringify({ provider: 'github', token })}`).replaceAll('<', '\\u003c')
  const nonce = crypto.randomUUID()
  headers.set('Content-Type', 'text/html; charset=utf-8')
  headers.set('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`)
  return privateResponse(`<!doctype html><meta charset="utf-8"><title>Taní-tani Admin</title>
<script nonce="${nonce}">
const origin = ${JSON.stringify(origin)};
window.addEventListener('message', event => {
  if (event.origin !== origin || event.source !== window.opener || event.data !== 'authorizing:github') return;
  window.opener.postMessage(${message}, origin);
});
if (window.opener) window.opener.postMessage('authorizing:github', origin);
else window.location.replace('/admin/');
</script>`, { headers })
}

export async function handleAuth(request, env, fetcher = fetch, verificationKey = googleKeys) {
  const url = new URL(request.url)
  if (!['/auth', '/auth/session', '/auth/logout', '/auth/callback', '/auth/callback/'].includes(url.pathname)) return null
  if (request.method !== 'GET') return privateResponse(null, { status: 405, headers: { Allow: 'GET' } })
  const origin = new URL(env.PUBLIC_ORIGIN).origin
  if (url.origin !== origin) return privateResponse(null, { status: 403 })
  if (url.pathname === '/auth/logout') return privateResponse(null, {
    status: 303, headers: { Location: '/admin/', 'Set-Cookie': setCookie(sessionCookie, '', 0) },
  })
  const current = await editorSession(request, env)
  if (url.pathname === '/auth/session') return privateResponse(JSON.stringify({ cloudflare: true, authenticated: Boolean(current) }), {
    status: current ? 200 : 401, headers: { 'Content-Type': 'application/json' },
  })
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.SESSION_SECRET || !env.ADMIN_EMAILS) {
    return privateResponse('authentication_not_configured', { status: 503 })
  }
  if (url.pathname === '/auth') {
    const site = url.searchParams.get('site_id')
    if (site && site !== new URL(origin).host) return privateResponse(null, { status: 403 })
    const returnTo = ['/admin/', '/admin/feedback'].includes(url.searchParams.get('returnTo')) ? url.searchParams.get('returnTo') : null
    if (current) return returnTo ? privateResponse(null, { status: 303, headers: { Location: returnTo } }) : cmsResponse(current, env)
    const state = crypto.randomUUID()
    const nonce = crypto.randomUUID()
    const verifier = encode(crypto.getRandomValues(new Uint8Array(32)))
    const challenge = encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))))
    const sealed = await seal({ kind: 'oauth', state, nonce, verifier, returnTo, expires: Date.now() + 600000 }, env.SESSION_SECRET)
    const target = new URL('https://accounts.google.com/o/oauth2/v2/auth')
    target.search = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: `${origin}/auth/callback/`,
      response_type: 'code', scope: 'openid email', state, nonce, code_challenge: challenge,
      code_challenge_method: 'S256', prompt: 'select_account' }).toString()
    return privateResponse(null, { status: 302, headers: { Location: target.href, 'Set-Cookie': setCookie(stateCookie, sealed, 600) } })
  }
  const state = await unseal(cookie(request, stateCookie), env.SESSION_SECRET, 'oauth')
  const code = url.searchParams.get('code')
  if (!state || !code || state.state !== url.searchParams.get('state')) return privateResponse('invalid_oauth_state', { status: 400 })
  const headers = new Headers()
  headers.append('Set-Cookie', setCookie(stateCookie, '', 0))
  let stage = 'exchange'
  try {
    const result = await fetcher('https://oauth2.googleapis.com/token', { method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
        code, code_verifier: state.verifier, grant_type: 'authorization_code', redirect_uri: `${origin}/auth/callback/` }),
    })
    if (!result.ok) {
      const failure = await result.json().catch(() => ({}))
      const reason = ['invalid_grant', 'invalid_client', 'unauthorized_client', 'invalid_request'].includes(failure.error) ? failure.error : 'token_exchange_failed'
      console.warn('google_auth_failed', reason)
      return privateResponse('not_authorized', { status: 403, headers })
    }
    const { id_token: idToken } = await result.json()
    stage = 'verify'
    const { payload } = await jwtVerify(idToken, verificationKey, { algorithms: ['RS256'],
      issuer: ['https://accounts.google.com', 'accounts.google.com'], audience: env.GOOGLE_CLIENT_ID,
      requiredClaims: ['sub', 'email', 'email_verified', 'nonce', 'exp', 'iat'],
    })
    if ((payload.azp && payload.azp !== env.GOOGLE_CLIENT_ID) || payload.nonce !== state.nonce || payload.email_verified !== true || !allowedEmail(payload.email, env)) {
      console.warn('google_auth_failed', { nonceMatches: payload.nonce === state.nonce, emailVerified: payload.email_verified === true, emailAllowed: allowedEmail(payload.email, env), authorizedParty: !payload.azp || payload.azp === env.GOOGLE_CLIENT_ID })
      return privateResponse('not_authorized', { status: 403, headers })
    }
    stage = 'session'
    const duration = 28800
    const session = { kind: 'session', email: payload.email.toLowerCase(), sub: payload.sub,
      sessionId: crypto.randomUUID(), expires: Date.now() + duration * 1000 }
    headers.append('Set-Cookie', setCookie(sessionCookie, await seal(session, env.SESSION_SECRET), duration))
    if (state.returnTo) {
      headers.set('Location', state.returnTo)
      return privateResponse(null, { status: 303, headers })
    }
    return cmsResponse(session, env, headers)
  } catch (error) {
    const code = /^ERR_(?:JWT|JWS|JWKS|JOSE)_[A-Z_]+$/.test(error?.code || '') ? error.code : 'verification_failed'
    const claim = ['aud', 'iss', 'sub', 'nonce', 'email', 'email_verified', 'iat', 'exp'].includes(error?.claim) ? error.claim : undefined
    console.warn('google_auth_failed', { code, claim, stage, type: ['TypeError', 'Error', 'DOMException', 'SyntaxError', 'ReferenceError', 'NotSupportedError', 'DataError'].includes(error?.name) ? error.name : 'other' })
    return privateResponse('not_authorized', { status: 403, headers })
  }
}
