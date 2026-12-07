import { existsSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { createApi } from './api.ts'
import { openDatabase } from './db/index.ts'
import { startMaintenance } from './maintenance.ts'
import { startWorker } from './worker.ts'

const port = Number(process.env.PORT ?? 3000)
const production = process.env.NODE_ENV === 'production'
const allowPrivateEndpoints = process.env.ALLOW_PRIVATE_ENDPOINTS === 'true' || !production
const dataDir = fileURLToPath(new URL('../../.data/pglite', import.meta.url))
if (!process.env.DATABASE_URL) mkdirSync(dataDir, { recursive: true })

const database = await openDatabase({ url: process.env.DATABASE_URL, dataDir })

// The worker runs in this process unless it is deployed separately (npm run worker).
const worker =
  process.env.WORKER === 'off'
    ? null
    : startWorker(database.db, { retryScale: Number(process.env.RETRY_SCALE ?? 1), blockPrivateAddresses: !allowPrivateEndpoints })
const stopMaintenance = startMaintenance(database.db, { eventDays: Number(process.env.EVENT_RETENTION_DAYS ?? 30) })

const app = new Hono()
app.route(
  '/',
  createApi(database.db, {
    allowPrivateEndpoints,
    secureCookies: production,
    onQueued: () => worker?.wake(),
    demo: process.env.DEMO === 'on' || (!production && process.env.DEMO !== 'off'),
    // Render sets RENDER_EXTERNAL_URL on every web service, so PUBLIC_URL is optional there.
    publicUrl: process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL,
  }),
)

// In production the API also serves the built dashboard.
const web = fileURLToPath(new URL('../../web/dist', import.meta.url))
if (existsSync(web)) {
  app.use('/*', serveStatic({ root: web }))
  app.get('*', serveStatic({ path: `${web}/index.html` }))
}

const server = serve({ fetch: app.fetch, port }, () => {
  console.log(`Wren on http://localhost:${port} (${process.env.DATABASE_URL ? 'Postgres' : 'embedded PGlite'}, worker ${worker ? 'on' : 'off'})`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    server.close()
    stopMaintenance()
    await worker?.stop()
    await database.close()
    process.exit(0)
  })
}
