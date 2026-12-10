import nextWorker from '../.open-next/worker.js'
import routes from '../.open-next/article-slugs.json' with { type: 'json' }
import { comparableSlug } from '../lib/slug.mjs'
import { handleGitHub } from './github.mjs'
import { handleAuth } from './auth.mjs'
import { handleFeedback, retryNotifications } from './feedback.mjs'
import { handleAdminAssets } from './admin.mjs'

const oversizedMediaPath = '/sites/default/files/nyomor_szelen.ppt'

const worker = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const auth = await handleAuth(request, env)
    if (auth) return auth
    const github = await handleGitHub(request, env)
    if (github) return github
    const feedback = await handleFeedback(request, env, ctx)
    if (feedback) return feedback
    const admin = await handleAdminAssets(request, env)
    if (admin) return admin
    if (url.pathname === oversizedMediaPath) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
      }
      // shortcut: R2 is not activated on the trial account; bind ARCHIVE_MEDIA before domain migration.
      if (!env.ARCHIVE_MEDIA) {
        const source = new URL(oversizedMediaPath, env.LEGACY_MEDIA_ORIGIN)
        if (source.origin === url.origin) return new Response(null, { status: 503 })
        return Response.redirect(source, 307)
      }
      const object = await env.ARCHIVE_MEDIA.get(oversizedMediaPath.slice(1),
        request.headers.has('range') ? { range: request.headers } : {})
      if (!object) return new Response(null, { status: 404 })
      const headers = new Headers({
        'Content-Type': 'application/vnd.ms-powerpoint',
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex, nofollow',
        'ETag': object.httpEtag,
        'Accept-Ranges': 'bytes',
      })
      const partial = request.headers.has('range') && object.range
      if (partial) {
        const { offset, length } = object.range
        headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${object.size}`)
        headers.set('Content-Length', String(length))
      } else {
        headers.set('Content-Length', String(object.size))
      }
      return new Response(request.method === 'HEAD' ? null : object.body, {
        status: partial ? 206 : 200,
        headers,
      })
    }
    const articlePath = url.pathname.match(/^\/cikkek\/([^/]+)$/)
    const match = articlePath || url.pathname.match(/^\/([^/]+)$/)
    if (match) {
      let slug
      try {
        slug = decodeURIComponent(match[1])
      } catch {
        return new Response(null, { status: 400 })
      }
      const key = comparableSlug(slug)
      const canonical = Object.hasOwn(routes.exact, slug)
        ? routes.exact[slug]
        : Object.hasOwn(routes.comparable, key) ? routes.comparable[key] : null
      if (canonical && canonical !== slug) {
        url.pathname = `/cikkek/${encodeURIComponent(canonical)}`
        return Response.redirect(url, articlePath ? 308 : 307)
      }
    }
    const response = await nextWorker.fetch(request, env, ctx)
    const preview = new Response(response.body, response)
    preview.headers.set('X-Robots-Tag', 'noindex, nofollow')
    return preview
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(retryNotifications(env))
  },
}

export default worker
