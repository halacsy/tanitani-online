import { editorSession, privateResponse } from './auth.mjs'

export function escapeHtml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

export function validateFeedback(data) {
  const result = Object.fromEntries(['name', 'email', 'message', 'page']
    .map(key => [key, String(data.get(key) || '').trim()]))
  if (!result.message || result.message.length > 10000 || result.name.length > 200 ||
      result.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.email) || result.page.length > 2048) return null
  if (result.page) {
    try {
      if (!['http:', 'https:'].includes(new URL(result.page).protocol)) return null
    } catch { return null }
  }
  return result
}

async function limitedBody(request) {
  const reader = request.body?.getReader()
  if (!reader) return ''
  const chunks = []
  let length = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    length += value.length
    if (length > 65536) { await reader.cancel(); return null }
    chunks.push(value)
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length }
  return new TextDecoder().decode(bytes)
}

export async function notifyFeedback(env, id, fetcher = fetch) {
  if (!env.MAIL_FROM || !env.MAIL_TO || (!env.EMAIL && !env.BREVO_API_KEY && !env.RESEND_API_KEY)) return false
  const item = await env.FEEDBACK_DB.prepare(
    'UPDATE feedback SET notification_status = ?, notification_attempts = notification_attempts + 1, notification_started_at = ? WHERE id = ? AND notification_status = ? AND (notification_attempts < 5 OR notification_started_at < ?) RETURNING *',
  ).bind('sending', Date.now(), id, 'pending', Date.now() - 3600000).first()
  if (!item) return false
  try {
    const message = { from: env.MAIL_FROM, to: JSON.parse(env.MAIL_TO), subject: 'Taní-tani – Visszajelzés',
      text: `${item.name}\n${item.email}\n${item.page}\n\n${item.message}`,
      replyTo: item.email }
    if (env.EMAIL) {
      await env.EMAIL.send(message)
    } else if (env.BREVO_API_KEY) {
      const response = await fetcher('https://api.brevo.com/v3/smtp/email', {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
        headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sender: { email: message.from, name: 'Taní-tani' },
          to: message.to.map(email => ({ email })), subject: message.subject,
          textContent: message.text, replyTo: { email: message.replyTo },
          headers: { IdempotencyKey: id } }),
      })
      if (!response.ok || !(await response.json()).messageId) throw new Error('mail_send_failed')
    } else {
      const response = await fetcher('https://api.resend.com/emails', {
        method: 'POST', headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json', 'Idempotency-Key': `feedback-${id}` },
        body: JSON.stringify({ ...message, reply_to: message.replyTo, replyTo: undefined }),
      })
      if (!response.ok) throw new Error('mail_send_failed')
    }
    await env.FEEDBACK_DB.prepare('UPDATE feedback SET notification_status = ?, notified_at = ? WHERE id = ? AND notification_started_at = ?')
      .bind('sent', Date.now(), id, item.notification_started_at).run()
    return true
  } catch {
    await env.FEEDBACK_DB.prepare('UPDATE feedback SET notification_status = ? WHERE id = ? AND notification_started_at = ?')
      .bind('pending', id, item.notification_started_at).run()
    return false
  }
}

export async function retryNotifications(env) {
  await env.FEEDBACK_DB.prepare('UPDATE feedback SET notification_status = ? WHERE notification_status = ? AND notification_started_at < ?')
    .bind('pending', 'sending', Date.now() - 900000).run()
  const { results } = await env.FEEDBACK_DB.prepare(
    'SELECT id FROM feedback WHERE notification_status = ? AND (notification_attempts < 5 OR notification_started_at < ?) ORDER BY created_at LIMIT 10',
  ).bind('pending', Date.now() - 3600000).all()
  for (const item of results) await notifyFeedback(env, item.id)
  await env.FEEDBACK_DB.prepare('DELETE FROM feedback_rate_limits WHERE expires_at < ?').bind(Date.now()).run()
}

export async function handleFeedback(request, env, ctx) {
  const url = new URL(request.url)
  if (url.pathname === '/__forms.html' && request.method === 'POST') {
    if (!env.FEEDBACK_DB || !env.SESSION_SECRET) return privateResponse(null, { status: 503 })
    if (request.headers.get('origin') !== env.PUBLIC_ORIGIN || url.origin !== env.PUBLIC_ORIGIN) {
      return privateResponse(null, { status: 403 })
    }
    if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) {
      return privateResponse(null, { status: 415 })
    }
    const body = await limitedBody(request)
    if (body === null) return privateResponse(null, { status: 413 })
    const data = new URLSearchParams(body)
    if (data.get('bot-field')) return privateResponse(null, { status: 202 })
    const values = validateFeedback(data)
    if (!values || data.get('form-name') !== 'visszajelzes') return privateResponse(null, { status: 400 })
    const bucket = Math.floor(Date.now() / 900000)
    const bytes = new TextEncoder().encode(`${env.SESSION_SECRET}:${bucket}:${request.headers.get('cf-connecting-ip') || 'unknown'}`)
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
      .map(value => value.toString(16).padStart(2, '0')).join('')
    const rate = await env.FEEDBACK_DB.prepare(
      'INSERT INTO feedback_rate_limits(key, count, expires_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = count + 1 RETURNING count',
    ).bind(hash, Date.now() + 1800000).first()
    if (rate.count > 5) return privateResponse(null, { status: 429, headers: { 'Retry-After': '900' } })
    const id = crypto.randomUUID()
    await env.FEEDBACK_DB.prepare('INSERT INTO feedback(id, created_at, name, email, message, page) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, Date.now(), values.name, values.email, values.message, values.page).run()
    ctx.waitUntil(notifyFeedback(env, id))
    return privateResponse(null, { status: 201 })
  }
  if (url.pathname !== '/admin/feedback') return null
  if (request.method !== 'GET') return privateResponse(null, { status: 405 })
  const session = await editorSession(request, env)
  if (!session) {
    return privateResponse('<!doctype html><meta charset="utf-8"><title>Visszajelzés</title><a href="/auth?returnTo=/admin/feedback">Google</a>',
      { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }
  const page = Math.max(0, Math.min(10000, Number.parseInt(url.searchParams.get('page') || '0', 10) || 0))
  const { results } = await env.FEEDBACK_DB.prepare('SELECT id, created_at, name, email, message, page, notification_status FROM feedback ORDER BY created_at DESC, id LIMIT 51 OFFSET ?')
    .bind(page * 50).all()
  const items = results.slice(0, 50).map(item => `<article><time>${escapeHtml(new Date(item.created_at).toISOString())}</time>
<h2>${escapeHtml(item.name)}</h2><p>${escapeHtml(item.email)}</p><p>${escapeHtml(item.page)}</p>
<pre>${escapeHtml(item.message)}</pre><small>${escapeHtml(item.notification_status)}</small></article>`).join('')
  return privateResponse(`<!doctype html><html lang="hu"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Visszajelzés</title>
<style>body{font:16px system-ui;max-width:960px;margin:32px auto;padding:16px}article{border-bottom:1px solid #ccc;padding:24px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}p{overflow-wrap:anywhere}nav{display:flex;gap:24px}</style>
<nav><a href="/admin/">Taní-tani Admin</a><a href="/auth/logout">Kijelentkezés</a></nav><h1>Visszajelzés</h1>${items}
<nav>${page > 0 ? `<a href="?page=${page - 1}">←</a>` : ''}${results.length > 50 ? `<a href="?page=${page + 1}">→</a>` : ''}</nav></html>`,
  { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'" } })
}
