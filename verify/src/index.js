import { createHmac, timingSafeEqual } from 'node:crypto'

export class WebhookVerificationError extends Error {
  name = 'WebhookVerificationError'
}

function header(headers, name) {
  if (typeof headers?.get === 'function') return headers.get(name) ?? undefined
  const value = headers?.[name] ?? headers?.[name.toLowerCase()]
  return Array.isArray(value) ? value[0] : value
}

function keyOf(secret) {
  if (typeof secret !== 'string' || !secret.startsWith('whsec_')) throw new TypeError('The signing secret starts with whsec_')
  return Buffer.from(secret.slice('whsec_'.length), 'base64')
}

/**
 * Check that a webhook came from Homing and is fresh, then return its parsed body.
 *
 * Pass the raw request body exactly as received (a string or Buffer): parsing
 * and re-serialising JSON changes the bytes and breaks the signature.
 * Throws WebhookVerificationError when anything is wrong.
 */
export function verifyWebhook(secret, headers, rawBody, { toleranceSeconds = 300, now = Date.now() } = {}) {
  const id = header(headers, 'webhook-id')
  const timestamp = header(headers, 'webhook-timestamp')
  const signatures = header(headers, 'webhook-signature')
  if (!id || !timestamp || !signatures) throw new WebhookVerificationError('Missing webhook-id, webhook-timestamp or webhook-signature header')

  const seconds = Number(timestamp)
  if (!Number.isInteger(seconds)) throw new WebhookVerificationError('Invalid webhook-timestamp')
  if (Math.abs(now / 1000 - seconds) > toleranceSeconds) throw new WebhookVerificationError('Timestamp is too old or too far in the future')

  const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody)
  const expected = createHmac('sha256', keyOf(secret)).update(`${id}.${seconds}.${body}`).digest()
  const valid = signatures.split(' ').some((part) => {
    const [version, value] = part.split(',', 2)
    if (version !== 'v1' || !value) return false
    const given = Buffer.from(value, 'base64')
    return given.length === expected.length && timingSafeEqual(given, expected)
  })
  if (!valid) throw new WebhookVerificationError('No matching signature')

  return JSON.parse(body)
}
