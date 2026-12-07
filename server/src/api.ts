import { getConnInfo } from '@hono/node-server/conninfo'
import { and, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import { secureHeaders } from 'hono/secure-headers'
import { z } from 'zod'
import { appForApiKey, createApiKey, createSession, deleteSession, forgetApiKeys, hashPassword, userForSession, verifyPassword } from './auth.ts'
import type { Db } from './db/index.ts'
import { apiKeys, apps, attempts, deliveries, endpoints, events, users } from './db/schema.ts'
import { createDemoAccount, SANDBOX, sendDemoTraffic } from './demo.ts'
import { newId } from './ids.ts'
import { ingestEvent, replayDelivery } from './ingest.ts'
import { newSigningSecret } from './signing.ts'
import { checkEndpointUrl } from './urls.ts'

export interface ApiOptions {
  /** Allow endpoints on localhost and private networks (development only). */
  allowPrivateEndpoints?: boolean
  /** Send the session cookie only over HTTPS. */
  secureCookies?: boolean
  /** Called after new deliveries are queued, so an in-process worker can start at once. */
  onQueued?: () => void
  /** Offer one-click demo accounts and host the sandbox receivers they send to. */
  demo?: boolean
  /** The public origin, e.g. https://wren.example.com; otherwise taken from the request. */
  publicUrl?: string
}

type Env = { Variables: { userId: string; demo: boolean; appId: string } }

const COOKIE = 'wren_session'

const credentials = z.object({ email: z.email().max(200), password: z.string().min(8).max(200) })
const eventType = z.string().min(1).max(100).regex(/^[a-zA-Z0-9_.:-]+$/, 'Use letters, numbers, dots, dashes, underscores or colons')
const typeFilter = z.string().min(1).max(100).regex(/^(\*|[a-zA-Z0-9_.:-]+(\.\*)?)$/, 'Use an event type, a prefix like payment.*, or *')
const newEvent = z.object({ type: eventType, payload: z.unknown().default(null), idempotencyKey: z.string().min(1).max(200).optional() })
const endpointInput = z.object({
  url: z.string().max(2000),
  description: z.string().max(200).default(''),
  eventTypes: z.array(typeFilter).max(50).default([]),
})
// No defaults here: a field left out of an update must stay as it is, not reset to its default.
const endpointPatch = z.object({
  url: z.string().max(2000).optional(),
  description: z.string().max(200).optional(),
  eventTypes: z.array(typeFilter).max(50).optional(),
  disabled: z.boolean().optional(),
})

async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  if (!(c.req.header('content-type') ?? '').includes('application/json')) {
    throw new HTTPException(415, { message: 'Send JSON with Content-Type: application/json' })
  }
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new HTTPException(400, { message: `${issue.path.join('.') || 'body'}: ${issue.message}` })
  }
  return parsed.data
}

/** A tiny fixed-window limiter, enough to slow down password guessing on one server. */
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { count: number; until: number }>()
  return (key: string) => {
    const now = Date.now()
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.until < now) hits.delete(k)
    const entry = hits.get(key)
    if (!entry || entry.until < now) {
      hits.set(key, { count: 1, until: now + windowMs })
      return true
    }
    entry.count++
    return entry.count <= max
  }
}

/**
 * The caller's address. Behind a proxy it is the last X-Forwarded-For entry,
 * the one the proxy added; earlier entries come from the client and can be forged.
 */
function clientIp(c: Context): string {
  const forwarded = c.req.header('x-forwarded-for')
  if (forwarded) return forwarded.split(',').at(-1)!.trim()
  try {
    return getConnInfo(c).remote.address ?? 'unknown'
  } catch {
    return 'unknown' // not running under the Node server, e.g. in tests
  }
}

export function createApi(db: Db, options: ApiOptions = {}) {
  const api = new Hono<Env>()
  const loginLimit = limiter(10, 60_000)
  const signupLimit = limiter(5, 60 * 60_000)
  const demoLimit = limiter(20, 60 * 60_000)

  api.use('*', secureHeaders())

  api.onError((err, c) => {
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status)
    console.error(err)
    return c.json({ error: 'Something went wrong' }, 500)
  })

  const startSession = async (c: Context, userId: string) => {
    const { token, expires } = await createSession(db, userId)
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Strict', secure: options.secureCookies, path: '/', expires })
  }

  // ---------- Dashboard accounts ----------

  api.get('/api/health', async (c) => {
    await db.execute(sql`SELECT 1`)
    return c.json({ ok: true })
  })

  api.get('/api/config', (c) => c.json({ demo: options.demo ?? false }))

  api.post('/api/auth/signup', async (c) => {
    if (!signupLimit(clientIp(c))) throw new HTTPException(429, { message: 'Too many new accounts from here. Try again later.' })
    const { email, password } = await body(c, credentials)
    const normalized = email.toLowerCase()
    const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, normalized))
    if (existing) throw new HTTPException(409, { message: 'An account with this email already exists' })
    const id = newId('usr')
    await db.insert(users).values({ id, email: normalized, passwordHash: await hashPassword(password) })
    await startSession(c, id)
    return c.json({ id, email: normalized, demo: false }, 201)
  })

  api.post('/api/auth/login', async (c) => {
    if (!loginLimit(clientIp(c))) throw new HTTPException(429, { message: 'Too many attempts. Wait a minute and try again.' })
    const { email, password } = await body(c, credentials)
    const [user] = await db.select().from(users).where(eq(users.email, email.toLowerCase()))
    if (!user || !(await verifyPassword(password, user.passwordHash))) throw new HTTPException(401, { message: 'Wrong email or password' })
    await startSession(c, user.id)
    return c.json({ id: user.id, email: user.email, demo: user.demo })
  })

  api.post('/api/auth/logout', async (c) => {
    const token = getCookie(c, COOKIE)
    if (token) await deleteSession(db, token)
    deleteCookie(c, COOKIE, { path: '/' })
    return c.json({ ok: true })
  })

  api.get('/api/auth/me', async (c) => {
    const user = await userForSession(db, getCookie(c, COOKIE))
    if (!user) throw new HTTPException(401, { message: 'Not signed in' })
    return c.json(user)
  })

  // ---------- Demo sandbox ----------

  if (options.demo) {
    let warnedPrivateDemo = false
    api.post('/api/demo', async (c) => {
      if (!demoLimit(clientIp(c))) throw new HTTPException(429, { message: 'Too many demos from here. Try again in an hour.' })
      const proto = c.req.header('x-forwarded-proto')?.split(',')[0].trim()
      const url = new URL(c.req.url)
      const origin = options.publicUrl ?? `${proto ?? url.protocol.slice(0, -1)}://${c.req.header('host') ?? url.host}`
      if (!options.allowPrivateEndpoints && checkEndpointUrl(origin, false) && !warnedPrivateDemo) {
        warnedPrivateDemo = true
        console.warn(`Demo receivers are at ${origin}, a private address, so deliveries to them will be refused. Set PUBLIC_URL to the public address, or ALLOW_PRIVATE_ENDPOINTS=true for a local run.`)
      }
      const { userId, appId } = await createDemoAccount(db, origin.replace(/\/$/, ''))
      options.onQueued?.()
      await startSession(c, userId)
      return c.json({ appId }, 201)
    })

    api.post('/api/sandbox/:name', async (c) => {
      const receiver = SANDBOX[c.req.param('name')]
      if (!receiver) return c.json({ error: 'No such sandbox receiver' }, 404)
      await c.req.text()
      const [lo, hi] = receiver.latency
      await new Promise((r) => setTimeout(r, lo + Math.random() * (hi - lo)))
      const status = receiver.status()
      return c.body(receiver.body(status), status as 200, { 'content-type': 'text/plain' })
    })
  }

  // ---------- Dashboard: apps and everything in them ----------

  api.use('/api/apps/*', async (c, next) => {
    const user = await userForSession(db, getCookie(c, COOKIE))
    if (!user) throw new HTTPException(401, { message: 'Not signed in' })
    c.set('userId', user.id)
    c.set('demo', user.demo)
    // Mutations must be JSON: browsers cannot send that cross-site without a CORS preflight, which closes CSRF.
    if (c.req.method !== 'GET' && c.req.method !== 'DELETE' && !(c.req.header('content-type') ?? '').includes('application/json')) {
      throw new HTTPException(415, { message: 'Send JSON with Content-Type: application/json' })
    }
    await next()
  })

  api.use('/api/apps/:appId/*', async (c, next) => {
    const [app] = await db.select({ id: apps.id }).from(apps).where(and(eq(apps.id, c.req.param('appId')), eq(apps.userId, c.get('userId'))))
    if (!app) throw new HTTPException(404, { message: 'App not found' })
    c.set('appId', app.id)
    await next()
  })

  api.get('/api/apps', async (c) => {
    return c.json(await db.select().from(apps).where(eq(apps.userId, c.get('userId'))).orderBy(apps.createdAt))
  })

  api.post('/api/apps', async (c) => {
    const { name } = await body(c, z.object({ name: z.string().trim().min(1).max(80) }))
    const [app] = await db.insert(apps).values({ id: newId('app'), userId: c.get('userId'), name }).returning()
    const key = await createApiKey(db, app.id)
    return c.json({ app, apiKey: key }, 201)
  })

  // API keys
  api.get('/api/apps/:appId/keys', async (c) => {
    const keys = await db
      .select({ id: apiKeys.id, prefix: apiKeys.prefix, createdAt: apiKeys.createdAt, lastUsedAt: apiKeys.lastUsedAt })
      .from(apiKeys)
      .where(and(eq(apiKeys.appId, c.get('appId')), isNull(apiKeys.revokedAt)))
      .orderBy(apiKeys.createdAt)
    return c.json(keys)
  })

  api.post('/api/apps/:appId/keys', async (c) => c.json(await createApiKey(db, c.get('appId')), 201))

  api.delete('/api/apps/:appId/keys/:keyId', async (c) => {
    await db
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(and(eq(apiKeys.id, c.req.param('keyId')), eq(apiKeys.appId, c.get('appId'))))
    forgetApiKeys()
    return c.json({ ok: true })
  })

  // Endpoints
  const findEndpoint = async (c: Context<Env>) => {
    const [endpoint] = await db
      .select()
      .from(endpoints)
      .where(and(eq(endpoints.id, c.req.param('endpointId')!), eq(endpoints.appId, c.get('appId'))))
    if (!endpoint) throw new HTTPException(404, { message: 'Endpoint not found' })
    return endpoint
  }

  const validUrl = (url: string) => {
    const problem = checkEndpointUrl(url, options.allowPrivateEndpoints ?? false)
    if (problem) throw new HTTPException(400, { message: `url: ${problem}` })
    return url
  }

  api.get('/api/apps/:appId/endpoints', async (c) => {
    return c.json(await db.select().from(endpoints).where(eq(endpoints.appId, c.get('appId'))).orderBy(endpoints.createdAt))
  })

  api.post('/api/apps/:appId/endpoints', async (c) => {
    const input = await body(c, endpointInput)
    const [endpoint] = await db
      .insert(endpoints)
      .values({ id: newId('ep'), appId: c.get('appId'), url: validUrl(input.url), description: input.description, eventTypes: input.eventTypes, secret: newSigningSecret() })
      .returning()
    return c.json(endpoint, 201)
  })

  api.patch('/api/apps/:appId/endpoints/:endpointId', async (c) => {
    const endpoint = await findEndpoint(c)
    const input = await body(c, endpointPatch)
    const [updated] = await db
      .update(endpoints)
      .set({
        ...(input.url !== undefined && { url: validUrl(input.url) }),
        ...(input.description !== undefined && { description: input.description }),
        ...(input.eventTypes !== undefined && { eventTypes: input.eventTypes }),
        ...(input.disabled !== undefined && { disabled: input.disabled, disabledReason: input.disabled ? 'Disabled in the dashboard' : null }),
      })
      .where(eq(endpoints.id, endpoint.id))
      .returning()
    return c.json(updated)
  })

  api.post('/api/apps/:appId/endpoints/:endpointId/rotate-secret', async (c) => {
    const endpoint = await findEndpoint(c)
    const [updated] = await db.update(endpoints).set({ secret: newSigningSecret() }).where(eq(endpoints.id, endpoint.id)).returning()
    return c.json(updated)
  })

  api.delete('/api/apps/:appId/endpoints/:endpointId', async (c) => {
    const endpoint = await findEndpoint(c)
    await db.delete(endpoints).where(eq(endpoints.id, endpoint.id))
    return c.json({ ok: true })
  })

  // Events and deliveries
  api.post('/api/apps/:appId/demo-traffic', async (c) => {
    if (!c.get('demo')) throw new HTTPException(403, { message: 'Only demo accounts can generate traffic' })
    const deliveries = await sendDemoTraffic(db, c.get('appId'), 10)
    options.onQueued?.()
    return c.json({ events: 10, deliveries }, 202)
  })

  api.post('/api/apps/:appId/test-event', async (c) => {
    const result = await ingestEvent(db, c.get('appId'), { type: 'wren.test', payload: { message: 'Hello from Wren', sentAt: new Date().toISOString() } })
    options.onQueued?.()
    return c.json(result, 202)
  })

  api.get('/api/apps/:appId/events', async (c) => {
    const limit = Math.min(Number(c.req.query('limit') ?? 50) || 50, 200)
    const before = c.req.query('before')
    // ?status=failed lists only events with at least one delivery in that state.
    const status = z.enum(['pending', 'delivering', 'succeeded', 'failed']).optional().safeParse(c.req.query('status') || undefined)
    if (!status.success) throw new HTTPException(400, { message: 'status: use pending, delivering, succeeded or failed' })
    const page = await db
      .select()
      .from(events)
      .where(
        and(
          eq(events.appId, c.get('appId')),
          before ? lt(events.id, before) : undefined,
          status.data ? sql`EXISTS (SELECT 1 FROM deliveries d WHERE d.event_id = ${events.id} AND d.status = ${status.data})` : undefined,
        ),
      )
      .orderBy(desc(events.id))
      .limit(limit)
    const ids = page.map((e) => e.id)
    const rows = ids.length
      ? await db.select({ eventId: deliveries.eventId, status: deliveries.status }).from(deliveries).where(inArray(deliveries.eventId, ids))
      : []
    const counts = new Map<string, Record<string, number>>()
    for (const r of rows) {
      const entry = counts.get(r.eventId) ?? {}
      entry[r.status] = (entry[r.status] ?? 0) + 1
      counts.set(r.eventId, entry)
    }
    return c.json(page.map((e) => ({ ...e, deliveries: counts.get(e.id) ?? {} })))
  })

  api.get('/api/apps/:appId/events/:eventId', async (c) => {
    const [event] = await db.select().from(events).where(and(eq(events.id, c.req.param('eventId')), eq(events.appId, c.get('appId'))))
    if (!event) throw new HTTPException(404, { message: 'Event not found' })
    const list = await db
      .select({ delivery: deliveries, endpointUrl: endpoints.url })
      .from(deliveries)
      .innerJoin(endpoints, eq(endpoints.id, deliveries.endpointId))
      .where(eq(deliveries.eventId, event.id))
      .orderBy(deliveries.createdAt)
    const ids = list.map((d) => d.delivery.id)
    const tries = ids.length ? await db.select().from(attempts).where(inArray(attempts.deliveryId, ids)).orderBy(attempts.attempt) : []
    return c.json({
      event,
      deliveries: list.map(({ delivery, endpointUrl }) => ({ ...delivery, endpointUrl, attempts: tries.filter((t) => t.deliveryId === delivery.id) })),
    })
  })

  api.post('/api/apps/:appId/deliveries/:deliveryId/replay', async (c) => {
    const [original] = await db
      .select({ eventId: deliveries.eventId, endpointId: deliveries.endpointId })
      .from(deliveries)
      .innerJoin(events, eq(events.id, deliveries.eventId))
      .where(and(eq(deliveries.id, c.req.param('deliveryId')), eq(events.appId, c.get('appId'))))
    if (!original) throw new HTTPException(404, { message: 'Delivery not found' })
    const id = await replayDelivery(db, original.eventId, original.endpointId)
    options.onQueued?.()
    return c.json({ id }, 202)
  })

  api.get('/api/apps/:appId/stats', async (c) => {
    const appId = c.get('appId')
    const since = sql`now() - interval '24 hours'`
    const [totals] = (
      await db.execute<{ events: number; attempts: number; ok: number; p50: number | null; p95: number | null }>(sql`
        SELECT
          (SELECT count(*)::int FROM events WHERE app_id = ${appId} AND created_at > ${since}) AS events,
          count(a.id)::int AS attempts,
          count(a.id) FILTER (WHERE a.response_status BETWEEN 200 AND 299)::int AS ok,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY a.duration_ms) AS p50,
          percentile_cont(0.95) WITHIN GROUP (ORDER BY a.duration_ms) AS p95
        FROM attempts a
        JOIN deliveries d ON d.id = a.delivery_id
        JOIN events e ON e.id = d.event_id
        WHERE e.app_id = ${appId} AND a.started_at > ${since}`)
    ).rows
    const status = (
      await db.execute<{ status: string; n: number }>(sql`
        SELECT d.status, count(*)::int AS n FROM deliveries d JOIN events e ON e.id = d.event_id
        WHERE e.app_id = ${appId} AND d.created_at > ${since} GROUP BY d.status`)
    ).rows
    const hourly = (
      await db.execute<{ hour: string; ok: number; failed: number }>(sql`
        SELECT date_trunc('hour', a.started_at) AS hour,
          count(*) FILTER (WHERE a.response_status BETWEEN 200 AND 299)::int AS ok,
          count(*) FILTER (WHERE a.response_status IS NULL OR a.response_status NOT BETWEEN 200 AND 299)::int AS failed
        FROM attempts a JOIN deliveries d ON d.id = a.delivery_id JOIN events e ON e.id = d.event_id
        WHERE e.app_id = ${appId} AND a.started_at > ${since}
        GROUP BY 1 ORDER BY 1`)
    ).rows
    return c.json({
      events: totals.events,
      attempts: totals.attempts,
      successRate: totals.attempts ? totals.ok / totals.attempts : null,
      latencyMs: { p50: totals.p50 === null ? null : Math.round(Number(totals.p50)), p95: totals.p95 === null ? null : Math.round(Number(totals.p95)) },
      deliveries: Object.fromEntries(status.map((s) => [s.status, s.n])),
      hourly,
    })
  })

  // ---------- Public API for senders (API key) ----------

  api.use('/api/v1/*', async (c, next) => {
    const key = c.req.header('authorization')?.replace(/^Bearer\s+/i, '')
    const appId = await appForApiKey(db, key)
    if (!appId) throw new HTTPException(401, { message: 'Missing or invalid API key. Send Authorization: Bearer wk_live_...' })
    c.set('appId', appId)
    await next()
  })

  api.post('/api/v1/events', async (c) => {
    const input = await body(c, newEvent)
    const idempotencyKey = input.idempotencyKey ?? c.req.header('idempotency-key')
    const result = await ingestEvent(db, c.get('appId'), { ...input, idempotencyKey })
    if (result.deliveries > 0 && !result.duplicate) options.onQueued?.()
    return c.json({ id: result.event.id, type: result.event.type, deliveries: result.deliveries, duplicate: result.duplicate }, result.duplicate ? 200 : 202)
  })

  api.get('/api/v1/events/:eventId', async (c) => {
    const [event] = await db.select().from(events).where(and(eq(events.id, c.req.param('eventId')), eq(events.appId, c.get('appId'))))
    if (!event) throw new HTTPException(404, { message: 'Event not found' })
    const list = await db
      .select({ id: deliveries.id, endpointId: deliveries.endpointId, status: deliveries.status, attempts: deliveries.attemptCount, lastError: deliveries.lastError })
      .from(deliveries)
      .where(eq(deliveries.eventId, event.id))
    return c.json({ id: event.id, type: event.type, createdAt: event.createdAt, deliveries: list })
  })

  api.notFound((c) => c.json({ error: 'Not found' }, 404))
  return api
}
