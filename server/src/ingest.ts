import { and, eq, sql } from 'drizzle-orm'
import type { Db } from './db/index.ts'
import { deliveries, endpoints, events, type Event } from './db/schema.ts'
import { newId } from './ids.ts'

export interface NewEvent {
  type: string
  payload: unknown
  idempotencyKey?: string
}

export interface IngestResult {
  event: Event
  deliveries: number
  /** True when the idempotency key was seen before and the original event is returned. */
  duplicate: boolean
}

/**
 * Does an endpoint's filter list accept this event type? An empty list takes
 * everything, and a trailing `*` matches a prefix: `payment.*` takes `payment.succeeded`.
 */
export function acceptsType(filters: string[], type: string): boolean {
  if (filters.length === 0) return true
  return filters.some((f) => (f.endsWith('.*') ? type.startsWith(f.slice(0, -1)) : f === type || f === '*'))
}

/**
 * Store an event and queue one delivery per subscribed endpoint, in a single
 * transaction: either both exist or neither does.
 */
export async function ingestEvent(db: Db, appId: string, input: NewEvent): Promise<IngestResult> {
  return db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(events)
      .values({ id: newId('msg'), appId, type: input.type, payload: input.payload ?? null, idempotencyKey: input.idempotencyKey ?? null })
      .onConflictDoNothing()
      .returning()

    if (!inserted) {
      // Same idempotency key as an earlier event: hand back the original.
      const [original] = await tx
        .select()
        .from(events)
        .where(and(eq(events.appId, appId), eq(events.idempotencyKey, input.idempotencyKey!)))
      const [{ count }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(deliveries)
        .where(eq(deliveries.eventId, original.id))
      return { event: original, deliveries: count, duplicate: true }
    }

    const targets = (await tx.select().from(endpoints).where(and(eq(endpoints.appId, appId), eq(endpoints.disabled, false)))).filter((e) =>
      acceptsType(e.eventTypes, input.type),
    )
    if (targets.length > 0) {
      await tx.insert(deliveries).values(targets.map((e) => ({ id: newId('del'), eventId: inserted.id, endpointId: e.id })))
    }
    return { event: inserted, deliveries: targets.length, duplicate: false }
  })
}

/** Queue a fresh delivery of an existing event to one endpoint, e.g. after fixing a receiver. */
export async function replayDelivery(db: Db, eventId: string, endpointId: string): Promise<string> {
  const id = newId('del')
  await db.insert(deliveries).values({ id, eventId, endpointId })
  return id
}
