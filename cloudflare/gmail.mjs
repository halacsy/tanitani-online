import { Buffer } from 'node:buffer'

export const gmailSendScope = 'https://www.googleapis.com/auth/gmail.send'

export function gmailRawMessage(message, id) {
  const addresses = [message.from, ...message.to, message.replyTo]
  if (!addresses.every(value => typeof value === 'string' && /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(value)) ||
      !message.to.length || !/^[a-zA-Z0-9-]{1,100}$/.test(id)) throw new Error('invalid_mail_headers')
  const body = Buffer.from(message.text).toString('base64').match(/.{1,76}/g)?.join('\r\n') || ''
  return Buffer.from([
    `From: ${message.from}`, `To: ${message.to.join(', ')}`, `Reply-To: ${message.replyTo}`,
    `Subject: =?UTF-8?B?${Buffer.from(message.subject).toString('base64')}?=`,
    `Message-ID: <feedback-${id}@${message.from.split('@')[1]}>`, `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', body,
  ].join('\r\n')).toString('base64url')
}

export async function sendGmail(env, message, id, fetcher = fetch) {
  const raw = gmailRawMessage(message, id)
  const tokenResponse = await fetcher('https://oauth2.googleapis.com/token', {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: env.GMAIL_REFRESH_TOKEN, grant_type: 'refresh_token' }),
  })
  if (!tokenResponse.ok) throw new Error('gmail_token_failed')
  const token = await tokenResponse.json()
  if (!token.access_token) throw new Error('gmail_token_failed')
  // shortcut: Gmail has no idempotent send API; ambiguous network/DB failures can cause duplicate notifications.
  const response = await fetcher('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${token.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw }),
  })
  if (!response.ok || !(await response.json()).id) throw new Error('gmail_send_failed')
}
