import { and, eq, inArray, sql } from 'drizzle-orm'
import type { Db } from './db/index.ts'
import { attempts, deliveries, endpoints, events, type Delivery, type Endpoint, type Event } from './db/schema.ts'
import { newId } from './ids.ts'
import { MAX_ATTEMPTS, nextAttemptDelay } from './retry.ts'
import { signatureHeaders } from './signing.ts'
import { publicFetch } from './urls.ts'

export interface WorkerOptions {
  /** Deliveries claimed per poll. */
  batchSize?: number
  /** HTTP requests in flight at once. */
  concurrency?: number
  /** How long a claim lasts; if the worker dies, the delivery is retried after this. */
  leaseMs?: number
  /** Per-request timeout. */
  timeoutMs?: number
  /** Multiplier for the retry schedule; tests and demos use a tiny value. */
  retryScale?: number
  /** Pause between polls when there is nothing to do. */
  idleMs?: number
  /** Refuse to connect to private and local addresses, checked after DNS resolution. */
  blockPrivateAddresses?: boolean
  fetch?: typeof fetch
  random?: () => number
}

const DEFAULTS = { batchSize: 50, concurrency: 20, leaseMs: 60_000, timeoutMs: 10_000, retryScale: 1, idleMs: 500 }
const MAX_BODY = 4096

export type Outcome = 'succeeded' | 'retrying' | 'failed'

/**
 * Claim deliveries that are due, plus any whose lease ran out because a
 * worker died. SKIP LOCKED lets many workers poll at once without ever
 * claiming the same row.
 */
export async function claimDue(db: Db, limit: number, leaseMs: number): Promise<Delivery[]> {
  const result = await db.execute<Record<string, unknown>>(sql`
    UPDATE deliveries SET status = 'delivering', locked_until = now() + ${`${leaseMs} milliseconds`}::interval
    WHERE id IN (
      SELECT id FROM deliveries
      WHERE (status = 'pending' AND next_attempt_at <= now())
         OR (status = 'delivering' AND locked_until < now())
      ORDER BY next_attempt_at
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id`)
  const ids = result.rows.map((r) => String(r.id))
  if (ids.length === 0) return []
  return db.select().from(deliveries).where(inArray(deliveries.id, ids))
}

async function readSome(response: Response): Promise<string> {
  const text = await response.text()
  return text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}…` : text
}

type Target = { event: Event; endpoint: Endpoint }

/** Load the event and endpoint of every delivery in a batch with two queries, not two per delivery. */
async function loadTargets(db: Db, batch: Delivery[]): Promise<Map<string, Target>> {
  const eventIds = [...new Set(batch.map((d) => d.eventId))]
  const endpointIds = [...new Set(batch.map((d) => d.endpointId))]
  const [eventRows, endpointRows] = await Promise.all([
    db.select().from(events).where(inArray(events.id, eventIds)),
    db.select().from(endpoints).where(inArray(endpoints.id, endpointIds)),
  ])
  const eventById = new Map(eventRows.map((e) => [e.id, e]))
  const endpointById = new Map(endpointRows.map((e) => [e.id, e]))
  const targets = new Map<string, Target>()
  for (const d of batch) {
    const event = eventById.get(d.eventId)
    const endpoint = endpointById.get(d.endpointId)
    if (event && endpoint) targets.set(d.id, { event, endpoint })
  }
  return targets
}

/** Make one HTTP attempt for a claimed delivery and record what happened. */
export async function deliver(db: Db, delivery: Delivery, options: WorkerOptions = {}, preloaded?: Target): Promise<Outcome> {
  const opts = { ...DEFAULTS, ...options }
  const doFetch = options.fetch ?? (options.blockPrivateAddresses ? publicFetch : fetch)
  const row = preloaded ?? (await loadTargets(db, [delivery])).get(delivery.id)

  const finish = async (status: 'succeeded' | 'failed', lastError: string | null, attemptCount: number) => {
    await db
      .update(deliveries)
      .set({ status, lastError, attemptCount, lockedUntil: null, completedAt: new Date() })
      .where(and(eq(deliveries.id, delivery.id), eq(deliveries.status, 'delivering')))
  }

  if (!row || row.endpoint.disabled) {
    await finish('failed', row ? (row.endpoint.disabledReason ?? 'Endpoint disabled') : 'Event or endpoint deleted', delivery.attemptCount)
    return 'failed'
  }

  const { event, endpoint } = row
  const body = JSON.stringify({ type: event.type, timestamp: event.createdAt.toISOString(), data: event.payload })
  const attemptNo = delivery.attemptCount + 1
  const started = new Date()
  let status: number | null = null
  let responseBody: string | null = null
  let error: string | null = null

  try {
    const response = await doFetch(endpoint.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'Wren/0.1 (+https://github.com/saumya-st/wren)',
        ...signatureHeaders(endpoint.secret, event.id, body),
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(opts.timeoutMs),
    })
    status = response.status
    responseBody = await readSome(response)
  } catch (err) {
    error = err instanceof Error && err.name === 'TimeoutError' ? `Timed out after ${opts.timeoutMs} ms` : String(err instanceof Error ? (err.cause ?? err.message) : err)
  }

  await db.insert(attempts).values({
    id: newId('att'),
    deliveryId: delivery.id,
    attempt: attemptNo,
    startedAt: started,
    durationMs: Date.now() - started.getTime(),
    responseStatus: status,
    responseBody,
    error,
  })

  if (status !== null && status >= 200 && status < 300) {
    await finish('succeeded', null, attemptNo)
    return 'succeeded'
  }

  const reason = error ?? `HTTP ${status}`
  if (status === 410) {
    // The receiver says this endpoint is gone for good: stop sending to it.
    await db.update(endpoints).set({ disabled: true, disabledReason: 'Disabled after it returned 410 Gone' }).where(eq(endpoints.id, endpoint.id))
    await finish('failed', reason, attemptNo)
    return 'failed'
  }

  const delay = attemptNo < MAX_ATTEMPTS ? nextAttemptDelay(attemptNo, options.random, opts.retryScale) : null
  if (delay === null) {
    await finish('failed', reason, attemptNo)
    return 'failed'
  }
  await db
    .update(deliveries)
    .set({ status: 'pending', attemptCount: attemptNo, lastError: reason, lockedUntil: null, nextAttemptAt: new Date(Date.now() + delay) })
    .where(and(eq(deliveries.id, delivery.id), eq(deliveries.status, 'delivering')))
  return 'retrying'
}

/** Run `fn` over `items` with at most `limit` running at once. */
async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<unknown>): Promise<void> {
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++])
  })
  await Promise.all(runners)
}

/** Claim one batch and deliver it. Returns how many deliveries were attempted. */
export async function runOnce(db: Db, options: WorkerOptions = {}): Promise<number> {
  const opts = { ...DEFAULTS, ...options }
  const batch = await claimDue(db, opts.batchSize, opts.leaseMs)
  if (batch.length === 0) return 0
  const targets = await loadTargets(db, batch)
  await pool(batch, opts.concurrency, (d) => deliver(db, d, options, targets.get(d.id)))
  return batch.length
}

export interface RunningWorker {
  /** Skip the rest of an idle wait, e.g. because new deliveries were just queued. */
  wake(): void
  stop(): Promise<void>
}

/** Poll for due deliveries until stopped. Errors are logged and the loop carries on. */
export function startWorker(db: Db, options: WorkerOptions = {}, log: (msg: string) => void = console.error): RunningWorker {
  const opts = { ...DEFAULTS, ...options }
  let stopped = false
  let wake: (() => void) | null = null
  const loop = (async () => {
    while (!stopped) {
      let worked = 0
      try {
        worked = await runOnce(db, options)
      } catch (err) {
        log(`worker: ${err instanceof Error ? err.message : String(err)}`)
      }
      if (worked === 0 && !stopped) {
        await new Promise<void>((resolve) => {
          wake = resolve
          setTimeout(resolve, opts.idleMs)
        })
      }
    }
  })()
  return {
    wake() {
      wake?.()
    },
    async stop() {
      stopped = true
      wake?.()
      await loop
    },
  }
}
