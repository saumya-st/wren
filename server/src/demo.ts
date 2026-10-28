// The "Explore a live demo" sandbox: a throwaway account with a day of traffic
// already in it, sending to receivers that Wren itself hosts, so a visitor sees
// retries, failures and a disabled endpoint without setting anything up.
import type { Db } from './db/index.ts'
import { apps, attempts, deliveries, endpoints, events, users } from './db/schema.ts'
import { createApiKey } from './auth.ts'
import { newId, randomToken } from './ids.ts'
import { acceptsType, ingestEvent } from './ingest.ts'
import { MAX_ATTEMPTS, nextAttemptDelay } from './retry.ts'
import { newSigningSecret } from './signing.ts'

type Receiver = { status: () => number; body: (status: number) => string; latency: [number, number] }

/** Receivers served at /api/sandbox/:name. The demo's endpoints point at them. */
export const SANDBOX: Record<string, Receiver> = {
  // Always fine.
  billing: { status: () => 200, body: () => '{"received":true}', latency: [30, 160] },
  // Fails now and then, so some deliveries go through retries.
  analytics: { status: () => (Math.random() < 0.12 ? 500 : 200), body: (s) => (s === 200 ? 'ok' : 'Internal Server Error: upstream timeout'), latency: [80, 600] },
  // Went down a few hours before the demo started and stays down, so its deliveries pile up in retries.
  crm: { status: () => 503, body: () => 'Service Unavailable', latency: [5, 30] },
  // Decommissioned: the first delivery gets 410 Gone and Wren disables the endpoint.
  legacy: { status: () => 410, body: () => 'This webhook URL has been retired', latency: [10, 40] },
}

const ENDPOINTS = [
  { name: 'billing', description: 'Billing service', eventTypes: ['payment.*', 'refund.*'] },
  { name: 'analytics', description: 'Analytics pipeline (flaky)', eventTypes: [] },
  { name: 'crm', description: 'Old CRM (down)', eventTypes: ['customer.*'] },
  { name: 'legacy', description: 'Legacy order hook (retired)', eventTypes: ['order.*'] },
]

const TYPES = ['payment.succeeded', 'payment.succeeded', 'payment.succeeded', 'payment.failed', 'refund.created', 'customer.created', 'order.shipped', 'order.shipped']

const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)]
const between = ([lo, hi]: [number, number]) => Math.round(lo + Math.random() * (hi - lo))

let counter = 1000
export function demoEvent(): { type: string; payload: unknown } {
  const type = pick(TYPES)
  const n = ++counter + Math.floor(Math.random() * 9000)
  const amount = Math.round(Math.random() * 9000) + 99
  if (type.startsWith('payment.'))
    return { type, payload: { paymentId: `pay_${randomToken(6)}`, orderId: `ord_${n}`, amount, currency: 'INR', ...(type === 'payment.failed' && { reason: 'card_declined' }) } }
  if (type === 'refund.created') return { type, payload: { refundId: `rfd_${randomToken(6)}`, orderId: `ord_${n}`, amount: Math.round(amount / 2), currency: 'INR' } }
  if (type === 'customer.created') return { type, payload: { customerId: `cus_${randomToken(6)}`, plan: pick(['free', 'pro', 'team']) } }
  return { type, payload: { orderId: `ord_${n}`, carrier: pick(['Delhivery', 'Blue Dart', 'DTDC']), items: 1 + Math.floor(Math.random() * 4) } }
}

/**
 * Create a demo account: one app with four endpoints and about a day of
 * simulated history (events, deliveries and attempts with past timestamps),
 * then send a few real events so live deliveries start straight away.
 */
export async function createDemoAccount(db: Db, origin: string): Promise<{ userId: string; appId: string }> {
  const userId = newId('usr')
  const appId = newId('app')
  const now = Date.now()
  const start = now - 24 * 3600_000
  // An hour-long analytics outage some hours ago gives the chart something to show.
  const outage = { from: Math.round(now - (7 + Math.random() * 4) * 3600_000), to: 0 }
  outage.to = outage.from + 3600_000
  // The CRM answered fine until it went down, a few hours ago.
  const crmDownSince = Math.round(now - (2.5 + Math.random()) * 3600_000)

  const eps = ENDPOINTS.map((e) => ({
    id: newId('ep', start),
    appId,
    url: `${origin}/api/sandbox/${e.name}`,
    description: e.description,
    eventTypes: e.eventTypes,
    secret: newSigningSecret(),
    disabled: false,
    disabledReason: null as string | null,
    createdAt: new Date(start),
    name: e.name,
  }))

  const eventRows: (typeof events.$inferInsert)[] = []
  const deliveryRows: (typeof deliveries.$inferInsert)[] = []
  const attemptRows: (typeof attempts.$inferInsert)[] = []

  // 120 to 200 events spread over the day.
  const times = Array.from({ length: 120 + Math.floor(Math.random() * 80) }, () => Math.round(start + Math.random() * (now - start - 60_000))).sort((a, b) => a - b)
  for (const at of times) {
    const { type, payload } = demoEvent()
    const event = { id: newId('msg', at), appId, type, payload, createdAt: new Date(at) }
    eventRows.push(event)
    for (const ep of eps) {
      if (ep.disabled || !acceptsType(ep.eventTypes, type)) continue
      const receiver = SANDBOX[ep.name]
      const deliveryId = newId('del', at)
      let tryAt = at + between([200, 900])
      let n = 0
      let status: 'succeeded' | 'failed' | 'pending' = 'pending'
      let lastError: string | null = null
      let completedAt: Date | null = null
      while (tryAt < now) {
        n++
        const inOutage = ep.name === 'analytics' && tryAt >= outage.from && tryAt < outage.to
        const crmUp = ep.name === 'crm' && tryAt < crmDownSince
        const code = inOutage ? 503 : crmUp ? 200 : receiver.status()
        const duration = between(receiver.latency)
        const responseBody = inOutage ? 'Service Unavailable' : crmUp ? '{"ok":true}' : receiver.body(code)
        attemptRows.push({ id: newId('att', tryAt), deliveryId, attempt: n, startedAt: new Date(tryAt), durationMs: duration, responseStatus: code, responseBody, error: null })
        if (code >= 200 && code < 300) {
          status = 'succeeded'
          lastError = null
          completedAt = new Date(tryAt + duration)
          break
        }
        lastError = `HTTP ${code}`
        if (code === 410) {
          ep.disabled = true
          ep.disabledReason = 'Disabled after it returned 410 Gone'
        }
        const delay = code === 410 || n >= MAX_ATTEMPTS ? null : nextAttemptDelay(n)
        if (delay === null) {
          status = 'failed'
          completedAt = new Date(tryAt + duration)
          break
        }
        tryAt += delay
      }
      deliveryRows.push({ id: deliveryId, eventId: event.id, endpointId: ep.id, status, attemptCount: n, nextAttemptAt: new Date(status === 'pending' ? tryAt : at), lastError, createdAt: new Date(at), completedAt })
    }
  }

  await db.transaction(async (tx) => {
    await tx.insert(users).values({ id: userId, email: `visitor-${randomToken(4).toLowerCase()}@demo.wren`, passwordHash: 'demo:no-password', demo: true })
    await tx.insert(apps).values({ id: appId, userId, name: 'Acme Payments', createdAt: new Date(start) })
    await tx.insert(endpoints).values(eps.map(({ name: _, ...e }) => e))
    for (let i = 0; i < eventRows.length; i += 500) await tx.insert(events).values(eventRows.slice(i, i + 500))
    for (let i = 0; i < deliveryRows.length; i += 500) await tx.insert(deliveries).values(deliveryRows.slice(i, i + 500))
    for (let i = 0; i < attemptRows.length; i += 500) await tx.insert(attempts).values(attemptRows.slice(i, i + 500))
  })
  await createApiKey(db, appId)
  await sendDemoTraffic(db, appId, 4)
  return { userId, appId }
}

/** Send `count` random events to a demo app through the normal ingest path. */
export async function sendDemoTraffic(db: Db, appId: string, count: number): Promise<number> {
  let queued = 0
  for (let i = 0; i < count; i++) queued += (await ingestEvent(db, appId, demoEvent())).deliveries
  return queued
}
