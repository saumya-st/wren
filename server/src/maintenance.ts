import { sql } from 'drizzle-orm'
import type { Db } from './db/index.ts'

export interface RetentionOptions {
  /** Delete events (with their deliveries and attempts) older than this. */
  eventDays?: number
  /** Delete demo accounts, and everything in them, older than this. */
  demoHours?: number
}

const BATCH = 5000

async function count(db: Db, query: ReturnType<typeof sql>): Promise<number> {
  const result = await db.execute<{ n: number }>(sql`WITH gone AS (${query} RETURNING 1) SELECT count(*)::int AS n FROM gone`)
  return result.rows[0].n
}

/**
 * Delete what Wren no longer needs: old events, expired sessions and demo
 * accounts. Events with a delivery still in flight are kept whatever their age.
 * Deletes at most a few thousand events per call, so one run never holds long locks.
 */
export async function pruneOldData(db: Db, options: RetentionOptions = {}) {
  const eventDays = options.eventDays ?? 30
  const demoHours = options.demoHours ?? 24
  const demoUsers = await count(db, sql`DELETE FROM users WHERE demo AND created_at < now() - make_interval(hours => ${demoHours})`)
  const sessions = await count(db, sql`DELETE FROM sessions WHERE expires_at < now()`)
  const events = await count(
    db,
    sql`DELETE FROM events WHERE id IN (
      SELECT e.id FROM events e
      WHERE e.created_at < now() - make_interval(days => ${eventDays})
        AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.event_id = e.id AND d.status IN ('pending', 'delivering'))
      ORDER BY e.created_at
      LIMIT ${BATCH})`,
  )
  return { demoUsers, sessions, events }
}

/** Prune once shortly after start, then every hour. */
export function startMaintenance(db: Db, options: RetentionOptions = {}, log: (msg: string) => void = console.error): () => void {
  const run = () =>
    pruneOldData(db, options).catch((err) => log(`maintenance: ${err instanceof Error ? err.message : String(err)}`))
  const first = setTimeout(run, 10_000)
  const hourly = setInterval(run, 60 * 60_000)
  first.unref()
  hourly.unref()
  return () => {
    clearTimeout(first)
    clearInterval(hourly)
  }
}
