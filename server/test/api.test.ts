import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApi } from '../src/api.ts'
import type { Database } from '../src/db/index.ts'
import { runOnce } from '../src/worker.ts'
import { receiver, testDatabase } from './helpers.ts'

let database: Database
let api: ReturnType<typeof createApi>

beforeEach(async () => {
  database = await testDatabase()
  api = createApi(database.db, { allowPrivateEndpoints: true })
})
afterEach(() => database.close())

type Init = { method?: string; body?: unknown; cookie?: string; key?: string; headers?: Record<string, string> }

async function call(path: string, init: Init = {}) {
  const headers: Record<string, string> = { ...init.headers }
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  if (init.cookie) headers.cookie = init.cookie
  if (init.key) headers.authorization = `Bearer ${init.key}`
  const res = await api.request(path, { method: init.method ?? (init.body === undefined ? 'GET' : 'POST'), headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) })
  const text = await res.text()
  return { status: res.status, json: text ? JSON.parse(text) : null, setCookie: res.headers.get('set-cookie') }
}

async function signUp(email = 'asha@example.com') {
  const res = await call('/api/auth/signup', { body: { email, password: 'correct horse battery' } })
  expect(res.status).toBe(201)
  return res.setCookie!.split(';')[0]
}

describe('accounts', () => {
  it('signs up, reads the session and logs in again', async () => {
    const cookie = await signUp()
    expect(cookie).toMatch(/^wren_session=/)
    expect((await call('/api/auth/me', { cookie })).json).toMatchObject({ email: 'asha@example.com' })
    expect((await call('/api/auth/login', { body: { email: 'ASHA@example.com', password: 'wrong password!' } })).status).toBe(401)
    expect((await call('/api/auth/login', { body: { email: 'asha@example.com', password: 'correct horse battery' } })).status).toBe(200)
  })

  it('rejects duplicate accounts and weak input', async () => {
    await signUp()
    expect((await call('/api/auth/signup', { body: { email: 'asha@example.com', password: 'another password' } })).status).toBe(409)
    const weak = await call('/api/auth/signup', { body: { email: 'not-an-email', password: 'short' } })
    expect(weak.status).toBe(400)
    expect(weak.json.error).toMatch(/^email:/)
  })

  it('logs out', async () => {
    const cookie = await signUp()
    await call('/api/auth/logout', { cookie, method: 'POST' })
    expect((await call('/api/auth/me', { cookie })).status).toBe(401)
  })
})

describe('sending and delivering an event end to end', () => {
  it('goes from API call to signed delivery to the dashboard log', async () => {
    const r = await receiver()
    const cookie = await signUp()
    const created = await call('/api/apps', { cookie, body: { name: 'Acme Payments' } })
    expect(created.status).toBe(201)
    const appId = created.json.app.id
    const key = created.json.apiKey.key
    expect(key).toMatch(/^wk_live_/)

    const endpoint = await call(`/api/apps/${appId}/endpoints`, { cookie, body: { url: r.url, eventTypes: ['payment.*'] } })
    expect(endpoint.json.secret).toMatch(/^whsec_/)

    const sent = await call('/api/v1/events', { key, body: { type: 'payment.succeeded', payload: { amount: 499 } }, headers: { 'idempotency-key': 'pay_1' } })
    expect(sent.status).toBe(202)
    expect(sent.json).toMatchObject({ deliveries: 1, duplicate: false })
    const again = await call('/api/v1/events', { key, body: { type: 'payment.succeeded', payload: { amount: 499 } }, headers: { 'idempotency-key': 'pay_1' } })
    expect(again.json).toMatchObject({ id: sent.json.id, duplicate: true })

    await runOnce(database.db, { retryScale: 0 })
    expect(r.received).toHaveLength(1)

    const status = await call(`/api/v1/events/${sent.json.id}`, { key })
    expect(status.json.deliveries[0]).toMatchObject({ status: 'succeeded', attempts: 1 })

    const list = await call(`/api/apps/${appId}/events`, { cookie })
    expect(list.json[0]).toMatchObject({ id: sent.json.id, deliveries: { succeeded: 1 } })

    const detail = await call(`/api/apps/${appId}/events/${sent.json.id}`, { cookie })
    const delivery = detail.json.deliveries[0]
    expect(delivery).toMatchObject({ endpointUrl: r.url, status: 'succeeded' })
    expect(delivery.attempts[0]).toMatchObject({ attempt: 1, responseStatus: 200 })

    const replay = await call(`/api/apps/${appId}/deliveries/${delivery.id}/replay`, { cookie, body: {} })
    expect(replay.status).toBe(202)
    await runOnce(database.db, { retryScale: 0 })
    expect(r.received).toHaveLength(2)

    const stats = await call(`/api/apps/${appId}/stats`, { cookie })
    expect(stats.json).toMatchObject({ events: 1, attempts: 2, successRate: 1, deliveries: { succeeded: 2 } })
    expect(stats.json.latencyMs.p50).toBeGreaterThanOrEqual(0)
    await r.close()
  })
})

describe('access control and validation', () => {
  it('keeps one user out of another user’s apps', async () => {
    const asha = await signUp('asha@example.com')
    const ben = await signUp('ben@example.com')
    const { json } = await call('/api/apps', { cookie: asha, body: { name: 'Asha’s app' } })
    expect((await call(`/api/apps/${json.app.id}/endpoints`, { cookie: ben })).status).toBe(404)
    expect((await call('/api/apps', { cookie: ben })).json).toEqual([])
  })

  it('needs a valid, unrevoked API key to send events', async () => {
    const cookie = await signUp()
    const { json } = await call('/api/apps', { cookie, body: { name: 'A' } })
    const event = { type: 'x', payload: {} }
    expect((await call('/api/v1/events', { body: event })).status).toBe(401)
    expect((await call('/api/v1/events', { key: 'wk_live_nope', body: event })).status).toBe(401)
    expect((await call('/api/v1/events', { key: json.apiKey.key, body: event })).status).toBe(202)
    await call(`/api/apps/${json.app.id}/keys/${json.apiKey.id}`, { cookie, method: 'DELETE' })
    expect((await call('/api/v1/events', { key: json.apiKey.key, body: event })).status).toBe(401)
  })

  it('requires JSON for dashboard changes, which blocks cross-site form posts', async () => {
    const cookie = await signUp()
    const res = await api.request('/api/apps', { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=evil' })
    expect(res.status).toBe(415)
  })

  it('rejects private endpoint URLs outside development', async () => {
    const strict = createApi(database.db, { allowPrivateEndpoints: false })
    const cookie = await signUp()
    const { json } = await call('/api/apps', { cookie, body: { name: 'A' } })
    const post = (url: string) =>
      strict.request(`/api/apps/${json.app.id}/endpoints`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ url }) })
    for (const url of ['http://localhost:4000/hook', 'http://169.254.169.254/latest', 'http://10.0.0.5/x', 'ftp://example.com/x']) {
      expect((await post(url)).status).toBe(400)
    }
    expect((await post('https://hooks.example.com/wren')).status).toBe(201)
  })

  it('changes only the fields an endpoint update sends', async () => {
    const cookie = await signUp()
    const { json } = await call('/api/apps', { cookie, body: { name: 'A' } })
    const base = `/api/apps/${json.app.id}/endpoints`
    const created = await call(base, { cookie, body: { url: 'http://a.test/one', description: 'Billing', eventTypes: ['payment.*'] } })
    const updated = await call(`${base}/${created.json.id}`, { cookie, method: 'PATCH', body: { url: 'http://a.test/two' } })
    expect(updated.json).toMatchObject({ url: 'http://a.test/two', description: 'Billing', eventTypes: ['payment.*'] })
  })

  it('validates event types', async () => {
    const cookie = await signUp()
    const { json } = await call('/api/apps', { cookie, body: { name: 'A' } })
    const res = await call('/api/v1/events', { key: json.apiKey.key, body: { type: 'has spaces', payload: {} } })
    expect(res.status).toBe(400)
    expect(res.json.error).toMatch(/^type:/)
  })
})
