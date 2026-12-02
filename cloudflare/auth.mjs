const encoder = new TextEncoder()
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
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(secret),
    encoder.encode(JSON.stringify(value)))
  return `${encode(iv)}.${encode(new Uint8Array(encrypted))}`
}

export async function unseal(value, secret, kind) {
  try {
    const [iv, encrypted] = value.split('.')
    const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(iv) }, await key(secret), decode(encrypted))
    const payload = JSON.parse(new TextDecoder().decode(bytes))
    return payload.kind === kind && payload.expires > Date.now() ? payload : null
  } catch {
    return null
  }
}

function cookie(request, name) {
  return request.headers.get('cookie')?.split(';').map(value => value.trim())
    .find(value => value.startsWith(`${name}=`))?.slice(name.length + 1) || ''
}

function setCookie(name, value, maxAge) {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`
}

export function privateResponse(body, options = {}) {
  const headers = new Headers(options.headers)
  headers.set('Cache-Control', 'no-store')
  headers.set('X-Robots-Tag', 'noindex, nofollow')
  headers.set('Referrer-Policy', 'no-referrer')
  headers.set('X-Content-Type-Options', 'nosniff')
  return new Response(body, { ...options, headers })
}

export async function isEditor(token, env, fetcher = fetch) {
  if (!token) return false
  const response = await fetcher(`https://api.github.com/repos/${env.GITHUB_REPO}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'tanitani-cms' },
  })
  if (!response.ok) return false
  return (await response.json()).permissions?.push === true
}

export async function editorSession(request, env, fetcher = fetch) {
  const session = await unseal(cookie(request, sessionCookie), env.SESSION_SECRET, 'session')
  return session && await isEditor(session.token, env, fetcher) ? session : null
}

export async function handleAuth(request, env, fetcher = fetch) {
  const url = new URL(request.url)
  if (!['/auth', '/auth/callback', '/auth/session', '/auth/logout'].includes(url.pathname)) return null
  if (request.method !== 'GET') return privateResponse(null, { status: 405, headers: { Allow: 'GET' } })
  if (url.pathname === '/auth/session') {
    const session = await editorSession(request, env, fetcher)
    return privateResponse(JSON.stringify({ cloudflare: true, authenticated: Boolean(session) }), {
      status: session ? 200 : 401, headers: { 'Content-Type': 'application/json' },
    })
  }
  if (url.pathname === '/auth/logout') {
    return privateResponse(null, { status: 303, headers: { Location: '/admin/', 'Set-Cookie': setCookie(sessionCookie, '', 0) } })
  }
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET || !env.SESSION_SECRET) {
    return privateResponse('authentication_not_configured', { status: 503 })
  }
  const origin = new URL(env.PUBLIC_ORIGIN).origin
  if (url.origin !== origin) return privateResponse(null, { status: 403 })
  if (url.pathname === '/auth') {
    const site = url.searchParams.get('site_id')
    if (site && site !== new URL(origin).host) return privateResponse(null, { status: 403 })
    const nonce = crypto.randomUUID()
    const state = await seal({ kind: 'oauth', nonce, expires: Date.now() + 600000,
      inbox: url.searchParams.get('returnTo') === '/admin/feedback' }, env.SESSION_SECRET)
    const target = new URL('https://github.com/login/oauth/authorize')
    target.search = new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID,
      redirect_uri: `${origin}/auth/callback`, state: nonce }).toString()
    return privateResponse(null, { status: 302, headers: { Location: target.href,
      'Set-Cookie': setCookie(stateCookie, state, 600) } })
  }
  const state = await unseal(cookie(request, stateCookie), env.SESSION_SECRET, 'oauth')
  const code = url.searchParams.get('code')
  if (!state || !code || state.nonce !== url.searchParams.get('state')) {
    return privateResponse('invalid_oauth_state', { status: 400 })
  }
  const tokenResponse = await fetcher('https://github.com/login/oauth/access_token', {
    method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET,
      code, redirect_uri: `${origin}/auth/callback` }),
  })
  const credentials = tokenResponse.ok ? await tokenResponse.json() : {}
  if (!credentials.access_token || !await isEditor(credentials.access_token, env, fetcher)) {
    return privateResponse('not_authorized', { status: 403 })
  }
  const duration = Math.min(Number(credentials.expires_in) || 28800, 28800)
  const session = await seal({ kind: 'session', token: credentials.access_token,
    expires: Date.now() + duration * 1000 }, env.SESSION_SECRET)
  const headers = new Headers()
  headers.append('Set-Cookie', setCookie(stateCookie, '', 0))
  headers.append('Set-Cookie', setCookie(sessionCookie, session, duration))
  if (state.inbox) {
    headers.set('Location', '/admin/feedback')
    return privateResponse(null, { status: 303, headers })
  }
  const message = JSON.stringify(`authorization:github:success:${JSON.stringify({
    provider: 'github', token: credentials.access_token,
  })}`).replaceAll('<', '\\u003c')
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
