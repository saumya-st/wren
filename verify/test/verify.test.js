import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { describe, it } from 'node:test'
import { verifyWebhook, WebhookVerificationError } from '../src/index.js'

const secret = `whsec_${Buffer.from('a-test-key-of-24-bytes!!').toString('base64')}`
const now = 1_767_052_800_000
const body = JSON.stringify({ type: 'payment.succeeded', timestamp: '2026-01-01T00:00:00Z', data: { amount: 499 } })

function signed(overrides = {}) {
  const id = 'msg_01JB8ZK3Q9R2T6V8X0Y4Z7A1BC'
  const ts = String(now / 1000)
  const sig = createHmac('sha256', Buffer.from(secret.slice(6), 'base64')).update(`${id}.${ts}.${body}`).digest('base64')
  return { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}`, ...overrides }
}

describe('verifyWebhook', () => {
  it('accepts a valid webhook and returns the parsed event', () => {
    assert.deepEqual(verifyWebhook(secret, signed(), body, { now }).data, { amount: 499 })
  })

  it('works with Fetch API headers and Buffer bodies', () => {
    assert.equal(verifyWebhook(secret, new Headers(signed()), Buffer.from(body), { now }).type, 'payment.succeeded')
  })

  it('accepts any one of several signatures, as during secret rotation', () => {
    const headers = signed()
    headers['webhook-signature'] = `v1,b2xkLXNpZ25hdHVyZQ== ${headers['webhook-signature']}`
    assert.ok(verifyWebhook(secret, headers, body, { now }))
  })

  it('rejects a tampered body', () => {
    assert.throws(() => verifyWebhook(secret, signed(), body.replace('499', '1'), { now }), WebhookVerificationError)
  })

  it('rejects the wrong secret', () => {
    const other = `whsec_${Buffer.from('another-key-of-24-bytes!').toString('base64')}`
    assert.throws(() => verifyWebhook(other, signed(), body, { now }), /No matching signature/)
  })

  it('rejects old timestamps, which stops replayed requests', () => {
    assert.throws(() => verifyWebhook(secret, signed(), body, { now: now + 10 * 60 * 1000 }), /too old/)
  })

  it('rejects missing headers', () => {
    assert.throws(() => verifyWebhook(secret, { 'webhook-id': 'x' }, body, { now }), /Missing/)
  })
})
