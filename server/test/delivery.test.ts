import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Database } from '../src/db/index.ts'
import { attempts, deliveries, endpoints } from '../src/db/schema.ts'
import { acceptsType, ingestEvent, replayDelivery } from '../src/ingest.ts'
import { verifySignature } from '../src/signing.ts'
import { claimDue, runOnce } from '../src/worker.ts'
import { addEndpoint, receiver, seedApp, testDatabase } from './helpers.ts'

let database: Database
let appId: string
const FAST = { retryScale: 0, timeoutMs: 2000 }

beforeEach(async () => {
  database = await testDatabase()
  ;({ appId } = await seedApp(database))
})
afterEach(() => database.close())

const statusOf = async (id: string) => (await database.db.select().from(deliveries).where(eq(deliveries.id, id)))[0]

describe('acceptsType', () => {
  it('matches exact types, prefixes and everything', () => {
    expect(acceptsType([], 'payment.succeeded')).toBe(true)
    expect(acceptsType(['payment.*'], 'payment.succeeded')).toBe(true)
    expect(acceptsType(['payment.*'], 'refund.created')).toBe(false)
    expect(acceptsType(['refund.created'], 'refund.created')).toBe(true)
  })
})

describe('ingestEvent', () => {
  it('queues one delivery per subscribed, enabled endpoint', async () => {
    await addEndpoint(database, appId, 'http://a.test', ['payment.*'])
    await addEndpoint(database, appId, 'http://b.test')
    await addEndpoint(database, appId, 'http://c.test', ['refund.created'])
    const off = await addEndpoint(database, appId, 'http://d.test')
    await database.db.update(endpoints).set({ disabled: true }).where(eq(endpoints.id, off.id))

    const result = await ingestEvent(database.db, appId, { type: 'payment.succeeded', payload: { amount: 499 } })
    expect(result).toMatchObject({ deliveries: 2, duplicate: false })
    expect(result.event.id).toMatch(/^msg_[0-9A-Z]{26}$/)
  })

  it('returns the original event for a repeated idempotency key', async () => {
    await addEndpoint(database, appId, 'http://a.test')
    const first = await ingestEvent(database.db, appId, { type: 'order.paid', payload: {}, idempotencyKey: 'order-42' })
    const again = await ingestEvent(database.db, appId, { type: 'order.paid', payload: {}, idempotencyKey: 'order-42' })
    expect(again).toMatchObject({ duplicate: true, deliveries: 1 })
    expect(again.event.id).toBe(first.event.id)
    expect(await database.db.select().from(deliveries)).toHaveLength(1)
  })
})

describe('worker', () => {
  it('delivers a signed request that the receiver can verify', async () => {
    const r = await receiver()
    const endpoint = await addEndpoint(database, appId, r.url)
    const { event } = await ingestEvent(database.db, appId, { type: 'payment.succeeded', payload: { amount: 499 } })

    expect(await runOnce(database.db, FAST)).toBe(1)
    await r.close()

    const [req] = r.received
    expect(JSON.parse(req.body)).toMatchObject({ type: 'payment.succeeded', data: { amount: 499 } })
    expect(req.headers['webhook-id']).toBe(event.id)
    const ok = verifySignature(endpoint.secret, event.id, Number(req.headers['webhook-timestamp']), req.body, String(req.headers['webhook-signature']))
    expect(ok).toBe(true)

    const [delivery] = await database.db.select().from(deliveries)
    expect(delivery).toMatchObject({ status: 'succeeded', attemptCount: 1, lastError: null })
  })

  it('retries failures and records every attempt', async () => {
    const r = await receiver((n) => (n < 3 ? 503 : 200))
    await addEndpoint(database, appId, r.url)
    await ingestEvent(database.db, appId, { type: 'x', payload: {} })

    for (let i = 0; i < 3; i++) await runOnce(database.db, FAST)
    await r.close()

    const [delivery] = await database.db.select().from(deliveries)
    expect(delivery).toMatchObject({ status: 'succeeded', attemptCount: 3 })
    const tries = await database.db.select().from(attempts).orderBy(attempts.attempt)
    expect(tries.map((t) => t.responseStatus)).toEqual([503, 503, 200])
    expect(tries[0].responseBody).toBe('status 503')
  })

  it('schedules retries in the future instead of hammering the endpoint', async () => {
    const r = await receiver(() => 500)
    await addEndpoint(database, appId, r.url)
    await ingestEvent(database.db, appId, { type: 'x', payload: {} })

    await runOnce(database.db, { timeoutMs: 2000 })
    expect(await runOnce(database.db, { timeoutMs: 2000 })).toBe(0)
    await r.close()

    const [delivery] = await database.db.select().from(deliveries)
    expect(delivery.status).toBe('pending')
    const waitMs = delivery.nextAttemptAt.getTime() - Date.now()
    expect(waitMs).toBeGreaterThan(3000)
    expect(waitMs).toBeLessThan(5600)
  })

  it('gives up after the last attempt', async () => {
    const r = await receiver(() => 500)
    await addEndpoint(database, appId, r.url)
    await ingestEvent(database.db, appId, { type: 'x', payload: {} })

    for (let i = 0; i < 10; i++) await runOnce(database.db, FAST)
    await r.close()

    const [delivery] = await database.db.select().from(deliveries)
    expect(delivery).toMatchObject({ status: 'failed', attemptCount: 8, lastError: 'HTTP 500' })
    expect(r.received).toHaveLength(8)
  })

  it('disables an endpoint that answers 410 Gone', async () => {
    const r = await receiver(() => 410)
    const endpoint = await addEndpoint(database, appId, r.url)
    await ingestEvent(database.db, appId, { type: 'x', payload: {} })
    await runOnce(database.db, FAST)
    await r.close()

    const [after] = await database.db.select().from(endpoints).where(eq(endpoints.id, endpoint.id))
    expect(after).toMatchObject({ disabled: true, disabledReason: 'Disabled after it returned 410 Gone' })
    expect((await database.db.select().from(deliveries))[0].status).toBe('failed')
  })

  it('times out slow endpoints and records the reason', async () => {
    const r = await receiver(() => 'hang')
    await addEndpoint(database, appId, r.url)
    await ingestEvent(database.db, appId, { type: 'x', payload: {} })
    await runOnce(database.db, { retryScale: 0, timeoutMs: 200 })
    await r.close()

    const [attempt] = await database.db.select().from(attempts)
    expect(attempt).toMatchObject({ responseStatus: null, error: 'Timed out after 200 ms' })
  })

  it('records connection errors', async () => {
    const gone = await receiver()
    await gone.close()
    await addEndpoint(database, appId, gone.url)
    await ingestEvent(database.db, appId, { type: 'x', payload: {} })
    await runOnce(database.db, FAST)
    const [attempt] = await database.db.select().from(attempts)
    expect(attempt.responseStatus).toBeNull()
    expect(attempt.error).toMatch(/ECONNREFUSED|connect/i)
  })

  it('never lets two workers claim the same delivery, and reclaims expired leases', async () => {
    await addEndpoint(database, appId, 'http://a.test')
    for (let i = 0; i < 5; i++) await ingestEvent(database.db, appId, { type: 'x', payload: { i } })

    const first = await claimDue(database.db, 3, 60_000)
    const second = await claimDue(database.db, 10, 60_000)
    expect(first).toHaveLength(3)
    expect(second).toHaveLength(2)
    expect(new Set([...first, ...second].map((d) => d.id)).size).toBe(5)
    expect(await claimDue(database.db, 10, 60_000)).toHaveLength(0)

  })

  it('gives a delivery to another worker when the first one dies holding it', async () => {
    await addEndpoint(database, appId, 'http://a.test')
    await ingestEvent(database.db, appId, { type: 'x', payload: {} })

    // This worker claims with a 1 ms lease and then "crashes" without finishing.
    const [held] = await claimDue(database.db, 10, 1)
    await new Promise((r) => setTimeout(r, 20))
    const [reclaimed] = await claimDue(database.db, 10, 60_000)
    expect(reclaimed.id).toBe(held.id)
    expect(reclaimed.attemptCount).toBe(0)
  })

  it('replays an event to an endpoint as a new delivery', async () => {
    const r = await receiver()
    const endpoint = await addEndpoint(database, appId, r.url)
    const { event } = await ingestEvent(database.db, appId, { type: 'x', payload: {} })
    await runOnce(database.db, FAST)
    const replay = await replayDelivery(database.db, event.id, endpoint.id)
    await runOnce(database.db, FAST)
    await r.close()

    expect(r.received).toHaveLength(2)
    expect(r.received[1].headers['webhook-id']).toBe(event.id)
    expect((await statusOf(replay)).status).toBe('succeeded')
  })
})

describe('wren-verify', () => {
  it('accepts exactly what the worker sends', async () => {
    const { verifyWebhook } = await import('../../verify/src/index.js')
    const r = await receiver()
    const endpoint = await addEndpoint(database, appId, r.url)
    await ingestEvent(database.db, appId, { type: 'order.shipped', payload: { order: 42 } })
    await runOnce(database.db, FAST)
    await r.close()
    const [req] = r.received
    const headers = req.headers as Record<string, string>
    expect(verifyWebhook(endpoint.secret, headers, req.body)).toMatchObject({ type: 'order.shipped', data: { order: 42 } })
  })
})
