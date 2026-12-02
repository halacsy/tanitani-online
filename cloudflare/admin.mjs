import { privateResponse } from './auth.mjs'

export async function handleAdminAssets(request, env) {
  const url = new URL(request.url)
  if (!['/admin/config.yml', '/admin/', '/admin/index.html'].includes(url.pathname)) return null
  if (request.method !== 'GET' && request.method !== 'HEAD') return privateResponse(null, { status: 405 })
  const assetRequest = url.pathname === '/admin/'
    ? new Request(new URL('/admin/index.html', request.url), request) : request
  const response = await env.ASSETS.fetch(assetRequest)
  if (response.status !== 200) return response
  const headers = new Headers(response.headers)
  headers.delete('Content-Length')
  headers.delete('ETag')
  let body = await response.text()
  if (url.pathname === '/admin/config.yml') {
    body = body.replace(/^  base_url: .*$/m, `  base_url: ${env.PUBLIC_ORIGIN}`)
      .replace(/^  auth_endpoint: .*$/m, '  auth_endpoint: auth\n  preview_context: cloudflare/tanitani-online')
      .replace(/^site_url: .*$/m, `site_url: ${env.PUBLIC_ORIGIN}`)
      .replace(/^display_url: .*$/m, `display_url: ${env.PUBLIC_ORIGIN}`)
    headers.set('Content-Type', 'text/yaml; charset=utf-8')
  } else {
    body = body.replace('</body>', '<a href="/admin/feedback" target="_blank" rel="noopener" style="position:fixed;right:24px;bottom:16px;z-index:10000;background:white;padding:8px 16px;border:1px solid #ccc;border-radius:8px;font:14px system-ui">Visszajelzés</a></body>')
  }
  return privateResponse(request.method === 'HEAD' ? null : body, { headers })
}
