import { readdirSync, readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { sql } from 'drizzle-orm'
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres'
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite'
import pg from 'pg'
import * as schema from './schema.ts'

export type Db = ReturnType<typeof drizzlePglite<typeof schema>>

export interface Database {
  db: Db
  close(): Promise<void>
}

const MIGRATIONS = new URL('../../migrations/', import.meta.url)

/**
 * Connect to Postgres when `url` is set, otherwise to an embedded PGlite
 * database stored in `dataDir` (or kept in memory when that is omitted).
 */
export async function openDatabase(options: { url?: string; dataDir?: string } = {}): Promise<Database> {
  let database: Database
  if (options.url) {
    const pool = new pg.Pool({ connectionString: options.url, max: 10 })
    // Hosted Postgres (Neon, for one) closes idle connections when it scales to zero.
    // The pool replaces them on the next query; without a listener the error would crash the process.
    pool.on('error', (err) => console.warn(`Postgres dropped an idle connection: ${err.message}`))
    // Both drivers expose the same query builder; the cast lets the rest of the code use one type.
    database = { db: drizzlePg(pool, { schema }) as unknown as Db, close: () => pool.end() }
  } else {
    const client = new PGlite(options.dataDir)
    database = { db: drizzlePglite(client, { schema }), close: () => client.close() }
  }
  await migrate(database.db)
  return database
}

/** Apply migrations/*.sql in name order, each once, recording them in _migrations. */
export async function migrate(db: Db): Promise<string[]> {
  await db.execute(sql`CREATE TABLE IF NOT EXISTS _migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`)
  const done = await db.execute<{ name: string }>(sql`SELECT name FROM _migrations`)
  const applied = new Set(done.rows.map((r) => r.name))
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()
  const ran: string[] = []
  for (const file of files) {
    if (applied.has(file)) continue
    const text = readFileSync(new URL(file, MIGRATIONS), 'utf8')
    // One statement per call: PGlite's parameterised protocol runs a single statement at a time.
    const statements = text
      .replace(/--.*$/gm, '')
      .split(/;\s*$/m)
      .map((s) => s.trim())
      .filter(Boolean)
    await db.transaction(async (tx) => {
      for (const statement of statements) await tx.execute(sql.raw(statement))
      await tx.execute(sql`INSERT INTO _migrations (name) VALUES (${file})`)
    })
    ran.push(file)
  }
  return ran
}
