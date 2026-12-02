import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const origin = new URL(process.argv[2] || 'http://localhost:8787')
const manifest = JSON.parse(readFileSync('.next/prerender-manifest.json', 'utf8'))
const paths = Object.keys(manifest.routes).filter(path => !['/_not-found', '/_global-error'].includes(path))
assert(paths.length > 2000, 'Missing prerendered archive')

async function request(path, options = {}) {
  return fetch(new URL(path, origin), {
    redirect: 'manual', signal: AbortSignal.timeout(30000), ...options,
  })
}

const queue = [...paths]
await Promise.all(Array.from({ length: origin.hostname === 'localhost' ? 8 : 64 }, async () => {
  while (queue.length) {
    const path = queue.pop()
    const response = await request(path, { method: 'HEAD' })
    assert(response.status >= 200 && response.status < 400, `${path}: ${response.status}`)
    if (response.status >= 300) assert(response.headers.get('location'), path)
    await response.body?.cancel()
  }
}))
console.log(`Cloudflare: ${paths.length} prerendered routes passed`)

const article = '/cikkek/nemcsak-kevesebbet-hanem-maskent'
const variant = await request('/cikkek/nemcsak_kevesebbet_hanem_maskent?proba=1')
assert.equal(variant.status, 308)
assert.equal(new URL(variant.headers.get('location'), origin).pathname, article)
assert.equal(new URL(variant.headers.get('location'), origin).search, '?proba=1')
await variant.body?.cancel()
const legacyVariant = await request('/a_harzbergi_demokratikus_iskola%20')
assert.equal(legacyVariant.status, 307)
assert.equal(new URL(legacyVariant.headers.get('location'), origin).pathname,
  '/cikkek/a_harzbergi_demokratikus_iskola')
await legacyVariant.body?.cancel()
const rsc = await request(article, { headers: { RSC: '1' } })
assert.equal(rsc.status, 200)
assert.match(rsc.headers.get('content-type'), /text\/x-component/)
await rsc.body?.cancel()
assert.equal((await request('/cikkek/constructor')).status, 404)
assert.equal((await request('/cikkek/%E0%A4%A')).status, 400)
const rss = await request('/rss.xml')
assert.equal(rss.status, 200)
assert.equal(((await rss.text()).match(/<item>/g) || []).length, 50)
assert.match(await (await request('/robots.txt')).text(), /Disallow: \//)

const mediaPath = '/sites/default/files/nyomor_szelen.ppt'
const media = await request(mediaPath)
if (process.argv.includes('--legacy-media')) {
  assert.equal(media.status, 307)
  assert.equal(media.headers.get('location'), `https://www.tani-tani.info${mediaPath}`)
  console.log('Cloudflare: large media explicitly redirects to the original server')
} else {
  assert.equal(media.status, 200)
  const hash = data => createHash('sha256').update(data).digest('hex')
  assert.equal(hash(Buffer.from(await media.arrayBuffer())), hash(readFileSync(`public${mediaPath}`)))
  const range = await request(mediaPath, { headers: { Range: 'bytes=0-15' } })
  assert.equal(range.status, 206)
  assert.equal((await range.arrayBuffer()).byteLength, 16)
}
console.log('Cloudflare: URL variants, RSC, RSS, robots, and media routing passed')
