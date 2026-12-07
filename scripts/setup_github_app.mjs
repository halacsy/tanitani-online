import http from 'node:http'
import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'

const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8').replace(/^\s*\/\/.*$/gm, ''))
const origin = config.vars.PUBLIC_ORIGIN
const state = randomBytes(32).toString('hex')
let port = 0
let app
const repoResponse = await fetch(`https://api.github.com/repos/${config.vars.GITHUB_REPO}`)
if (!repoResponse.ok) throw new Error('GitHub repository lookup failed')
const repo = await repoResponse.json()

const manifest = {
  name: 'Tani-tani Online CMS', url: `${origin}/admin/`, public: false,
  redirect_url: `http://127.0.0.1:${port}/callback`,
  hook_attributes: { url: origin, active: false },
  default_permissions: { contents: 'write', pull_requests: 'write', issues: 'write', statuses: 'read' },
  default_events: [],
}

async function storeSecrets(values) {
  await new Promise((resolve, reject) => {
    const child = spawn('npx', ['wrangler', 'versions', 'secret', 'bulk'], { stdio: ['pipe', 'inherit', 'inherit'] })
    child.stdin.end(JSON.stringify(values))
    child.on('error', reject)
    child.on('exit', code => code === 0 ? resolve() : reject(new Error('Secret storage failed')))
  })
}

const server = http.createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Referrer-Policy', 'no-referrer')
  if (request.headers.host !== `127.0.0.1:${port}` || request.method !== 'GET') {
    response.writeHead(403).end(); return
  }
  const url = new URL(request.url, `http://127.0.0.1:${port}`)
  if (url.pathname === '/setup') {
    const value = JSON.stringify(manifest).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    response.end(`<!doctype html><meta charset="utf-8"><title>Taní-tani Admin</title>
<form action="https://github.com/settings/apps/new?state=${state}" method="post">
<input type="hidden" name="manifest" value="${value}"><button>GitHub</button></form>`)
    return
  }
  if (url.pathname !== '/callback' || url.searchParams.get('state') !== state || !url.searchParams.get('code')) {
    response.writeHead(400).end(); return
  }
  try {
    if (!app) {
      const result = await fetch(`https://api.github.com/app-manifests/${encodeURIComponent(url.searchParams.get('code'))}/conversions`, {
        method: 'POST', headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'tanitani-setup' },
      })
      if (!result.ok) throw new Error('GitHub App conversion failed')
      const candidate = await result.json()
      if (candidate.owner?.login !== 'halacsy') throw new Error('Unexpected GitHub App owner')
      app = candidate
    }
    if (!app.id || !app.pem) throw new Error('Missing GitHub App credentials')
    await storeSecrets({ GITHUB_APP_ID: String(app.id), GITHUB_PRIVATE_KEY: app.pem })
    console.log(`GitHub App configured: ${app.html_url}`)
    const install = new URL(`${app.html_url}/installations/new`)
    install.searchParams.set('suggested_target_id', String(app.owner.id))
    install.searchParams.append('repository_ids[]', String(repo.id))
    response.writeHead(303, { Location: install.href }).end()
    app = null
    server.close()
  } catch (error) {
    console.error(error.message)
    response.writeHead(503).end('setup_failed')
  }
})

server.on('error', error => { console.error(error.code); process.exitCode = 1 })
server.listen(Number(process.env.TANITANI_SETUP_PORT || 0), '127.0.0.1', () => {
  port = server.address().port
  manifest.redirect_url = `http://127.0.0.1:${port}/callback`
  console.log(`GitHub App setup: http://127.0.0.1:${port}/setup`)
})
