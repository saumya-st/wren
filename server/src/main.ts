import { existsSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { createApi } from './api.ts'
import { openDatabase } from './db/index.ts'
import { startWorker } from './worker.ts'

const port = Number(process.env.PORT ?? 3000)
const production = process.env.NODE_ENV === 'production'
const dataDir = fileURLToPath(new URL('../../.data/pglite', import.meta.url))
if (!process.env.DATABASE_URL) mkdirSync(dataDir, { recursive: true })

const database = await openDatabase({ url: process.env.DATABASE_URL, dataDir })

// The worker runs in this process unless it is deployed separately (npm run worker).
const worker = process.env.WORKER === 'off' ? null : startWorker(database.db, { retryScale: Number(process.env.RETRY_SCALE ?? 1) })

const app = new Hono()
app.route(
  '/',
  createApi(database.db, {
    allowPrivateEndpoints: process.env.ALLOW_PRIVATE_ENDPOINTS === 'true' || !production,
    secureCookies: production,
    onQueued: () => worker?.wake(),
  }),
)

// In production the API also serves the built dashboard.
const web = fileURLToPath(new URL('../../web/dist', import.meta.url))
if (existsSync(web)) {
  app.use('/*', serveStatic({ root: web }))
  app.get('*', serveStatic({ path: `${web}/index.html` }))
}

const server = serve({ fetch: app.fetch, port }, () => {
  console.log(`Homing on http://localhost:${port} (${process.env.DATABASE_URL ? 'Postgres' : 'embedded PGlite'}, worker ${worker ? 'on' : 'off'})`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    server.close()
    await worker?.stop()
    await database.close()
    process.exit(0)
  })
}
