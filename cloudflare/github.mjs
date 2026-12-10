import { createPrivateKey } from 'node:crypto'
import { importPKCS8, SignJWT } from 'jose'
import { editorSession, privateResponse, unseal } from './auth.mjs'

let cachedToken

export async function installationToken(env, fetcher = fetch) {
  if (!env.GITHUB_APP_ID || !env.GITHUB_PRIVATE_KEY) throw new Error('GitHub App not configured')
  const cacheKey = `${env.GITHUB_APP_ID}:${env.GITHUB_REPO}`
  if (cachedToken?.key === cacheKey && cachedToken.privateKey === env.GITHUB_PRIVATE_KEY && cachedToken.expires > Date.now() + 60000) return cachedToken.token
  const pem = createPrivateKey(env.GITHUB_PRIVATE_KEY).export({ type: 'pkcs8', format: 'pem' })
  const key = await importPKCS8(pem, 'RS256')
  const now = Math.floor(Date.now() / 1000)
  const jwt = await new SignJWT({}).setProtectedHeader({ alg: 'RS256' })
    .setIssuer(String(env.GITHUB_APP_ID)).setIssuedAt(now - 60).setExpirationTime(now + 540).sign(key)
  const headers = { Authorization: `Bearer ${jwt}`, Accept: 'application/vnd.github+json', 'User-Agent': 'tanitani-cms' }
  const installation = await fetcher(`https://api.github.com/repos/${env.GITHUB_REPO}/installation`, { headers, redirect: 'manual' })
  if (!installation.ok) throw new Error('GitHub installation unavailable')
  const { id } = await installation.json()
  if (!Number.isSafeInteger(id)) throw new Error('Invalid installation')
  const response = await fetcher(`https://api.github.com/app/installations/${id}/access_tokens`, {
    method: 'POST', redirect: 'manual', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repositories: [env.GITHUB_REPO.split('/')[1]],
      permissions: { contents: 'write', pull_requests: 'write', issues: 'write', statuses: 'read' } }),
  })
  if (!response.ok) throw new Error('GitHub token unavailable')
  const result = await response.json()
  if (!result.token || !(Date.parse(result.expires_at) > Date.now())) throw new Error('Invalid GitHub token')
  cachedToken = { key: cacheKey, privateKey: env.GITHUB_PRIVATE_KEY, token: result.token, expires: Date.parse(result.expires_at) }
  return result.token
}

export async function handleGitHub(request, env, fetcher = fetch) {
  const url = new URL(request.url)
  const prefix = '/api/github'
  if (!url.pathname.startsWith(`${prefix}/`)) return null
  if (url.origin !== new URL(env.PUBLIC_ORIGIN).origin ||
      (request.headers.has('Origin') && request.headers.get('Origin') !== url.origin)) return privateResponse(null, { status: 403 })
  const identity = await editorSession(request, env)
  const token = request.headers.get('Authorization')?.match(/^(?:token|Bearer) (.+)$/i)?.[1]
  const session = await unseal(token || '', env.SESSION_SECRET, 'cms')
  if (!identity || !session || identity.sub !== session.sub || identity.email !== session.email || identity.sessionId !== session.sessionId) return privateResponse(null, { status: 401 })
  const path = url.pathname.slice(prefix.length)
  if (path === '/user' && request.method === 'GET') return privateResponse(JSON.stringify({
    id: identity.sub, login: `google-${identity.sub}`, name: identity.email, email: identity.email,
  }), { headers: { 'Content-Type': 'application/json' } })
  const repoPath = `/repos/${env.GITHUB_REPO}`
  // Never expose an arbitrary GitHub proxy, repository settings, or a path outside this installation.
  const relative = path.slice(repoPath.length)
  if (!path.startsWith(`${repoPath}/`) && path !== repoPath) return privateResponse(null, { status: 403 })
  if (/%(?:2e|5c|25)|\\/i.test(path)) return privateResponse(null, { status: 403 })
  const readOnly = request.method === 'GET'
  const resource = relative.split('/')[1]
  const allowed = readOnly ? ['', 'git', 'contents', 'branches', 'pulls', 'issues', 'commits', 'compare', 'labels'].includes(resource || '')
    : ['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method) && ['git', 'pulls', 'issues', 'labels'].includes(resource)
  if (resource === 'git' && !['blobs', 'trees', 'commits', 'refs', 'matching-refs'].includes(relative.split('/')[2])) return privateResponse(null, { status: 403 })
  if (!allowed) return privateResponse(null, { status: 403 })
  try {
    const upstream = await fetcher(`https://api.github.com${path}${url.search}`, {
      method: request.method, redirect: 'manual', headers: {
        Authorization: `Bearer ${await installationToken(env, fetcher)}`, 'User-Agent': 'tanitani-cms',
        Accept: request.headers.get('Accept') || 'application/vnd.github+json', 'Content-Type': 'application/json',
      }, body: readOnly ? undefined : request.body, duplex: 'half',
    })
    if (upstream.status >= 300 && upstream.status < 400) return privateResponse(null, { status: 502 })
    const headers = new Headers()
    for (const name of ['Content-Type', 'Retry-After', 'X-RateLimit-Remaining', 'X-RateLimit-Reset']) {
      if (upstream.headers.has(name)) headers.set(name, upstream.headers.get(name))
    }
    if (upstream.headers.has('Link')) headers.set('Link', upstream.headers.get('Link').replaceAll(`https://api.github.com${repoPath}`, `${url.origin}${prefix}${repoPath}`))
    let body = upstream.body
    if (path === repoPath && upstream.ok) {
      body = JSON.stringify({ ...await upstream.json(), permissions: { push: true } })
    }
    return privateResponse(body, { status: upstream.status, headers })
  } catch { return privateResponse('github_unavailable', { status: 503 }) }
}
