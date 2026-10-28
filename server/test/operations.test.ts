import { eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApi } from '../src/api.ts'
import type { Database } from '../src/db/index.ts'
import { deliveries, endpoints, events, users } from '../src/db/schema.ts'
import { ingestEvent } from '../src/ingest.ts'
import { pruneOldData } from '../src/maintenance.ts'
import { checkEndpointUrl, isPrivateAddress } from '../src/urls.ts'
import { runOnce } from '../src/worker.ts'
import { addEndpoint, receiver, seedApp, testDatabase } from './helpers.ts'

let database: Database
let api: ReturnType<typeof createApi>

beforeEach(async () => {
  database = await testDatabase()
  api = createApi(database.db, { allowPrivateEndpoints: true, demo: true, publicUrl: 'http://wren.test' })
})
afterEach(() => database.close())

async function call(path: string, init: { body?: unknown; cookie?: string } = {}) {
  const headers: Record<string, string> = {}
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  if (init.cookie) headers.cookie = init.cookie
  const res = await api.request(path, { method: init.body === undefined ? 'GET' : 'POST', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) })
  const text = await res.text()
  return { status: res.status, text, json: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null, setCookie: res.headers.get('set-cookie') }
}

describe('private addresses', () => {
  it('recognises internal ranges, including IPv4 addresses written as IPv6', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1']) {
      expect(isPrivateAddress(ip), ip).toBe(true)
    }
    for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '::ffff:808:808']) expect(isPrivateAddress(ip), ip).toBe(false)
    expect(checkEndpointUrl('http://[::ffff:127.0.0.1]/hook', false)).toMatch(/Private/)
  })

  it('refuses to deliver to a private address when blocking is on, whatever the stored URL', async () => {
    const r = await receiver()
    const { appId } = await seedApp(database)
    await addEndpoint(database, appId, r.url)
    await ingestEvent(database.db, appId, { type: 'payment.succeeded', payload: {} })
    await runOnce(database.db, { retryScale: 0, blockPrivateAddresses: true })
    expect(r.received).toHaveLength(0)
    const [delivery] = await database.db.select().from(deliveries)
    expect(delivery.lastError).toMatch(/private address/)
    await r.close()
  })
})

describe('retention', () => {
  it('deletes old finished events, expired demo accounts and nothing else', async () => {
    const { appId } = await seedApp(database)
    const r = await receiver()
    await addEndpoint(database, appId, r.url)
    const old = await ingestEvent(database.db, appId, { type: 'a', payload: {} })
    await runOnce(database.db, { retryScale: 0 })
    const stuck = await ingestEvent(database.db, appId, { type: 'b', payload: {} }) // still pending
    const fresh = await ingestEvent(database.db, appId, { type: 'c', payload: {} })
    await database.db.execute(sql`UPDATE events SET created_at = now() - interval '40 days' WHERE id IN (${old.event.id}, ${stuck.event.id})`)

    const demoUser = 'usr_demo'
    await database.db.insert(users).values({ id: demoUser, email: 'v@demo.wren', passwordHash: 'x', demo: true, createdAt: new Date(Date.now() - 25 * 3600_000) })

    expect(await pruneOldData(database.db, { eventDays: 30 })).toMatchObject({ events: 1, demoUsers: 1 })
    const left = (await database.db.select({ id: events.id }).from(events)).map((e) => e.id).sort()
    expect(left).toEqual([stuck.event.id, fresh.event.id].sort())
    expect(await database.db.select().from(users).where(eq(users.id, demoUser))).toHaveLength(0)
    await r.close()
  })
})

describe('demo sandbox', () => {
  it('creates a signed-in demo account with a day of history', async () => {
    const res = await call('/api/demo', { body: {} })
    expect(res.status).toBe(201)
    const cookie = res.setCookie!.split(';')[0]
    expect((await call('/api/auth/me', { cookie })).json).toMatchObject({ demo: true })

    const { appId } = res.json
    const eps = await database.db.select().from(endpoints).where(eq(endpoints.appId, appId))
    expect(eps.map((e) => e.url).sort()).toEqual(['analytics', 'billing', 'crm', 'legacy'].map((n) => `http://wren.test/api/sandbox/${n}`))
    expect(eps.find((e) => e.url.endsWith('/legacy'))).toMatchObject({ disabled: true })

    const stats = await call(`/api/apps/${appId}/stats`, { cookie })
    expect(stats.json.events).toBeGreaterThan(100)
    expect(stats.json.hourly.length).toBeGreaterThan(12)

    const failed = await call(`/api/apps/${appId}/events?status=failed`, { cookie })
    expect(failed.json.length).toBeGreaterThan(0)
    for (const e of failed.json) expect(e.deliveries.failed).toBeGreaterThan(0)

    expect((await call(`/api/apps/${appId}/demo-traffic`, { cookie, body: {} })).status).toBe(202)
  })

  it('keeps demo traffic to demo accounts and serves the sandbox receivers', async () => {
    const signup = await call('/api/auth/signup', { body: { email: 'asha@example.com', password: 'correct horse battery' } })
    const cookie = signup.setCookie!.split(';')[0]
    const app = await call('/api/apps', { cookie, body: { name: 'Mine' } })
    expect((await call(`/api/apps/${app.json.app.id}/demo-traffic`, { cookie, body: {} })).status).toBe(403)

    expect((await call('/api/sandbox/billing', { body: {} })).status).toBe(200)
    expect((await call('/api/sandbox/crm', { body: {} })).status).toBe(503)
    expect((await call('/api/sandbox/legacy', { body: {} })).status).toBe(410)
    expect((await call('/api/sandbox/nope', { body: {} })).status).toBe(404)
  })

  it('is off unless enabled', async () => {
    api = createApi(database.db, {})
    expect((await call('/api/config')).json).toEqual({ demo: false })
    expect((await call('/api/demo', { body: {} })).status).toBe(404)
    expect((await call('/api/health')).json).toEqual({ ok: true })
  })
})
