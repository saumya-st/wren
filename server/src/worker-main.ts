// A standalone delivery worker. Run as many as the load needs; they share work through the database.
import { openDatabase } from './db/index.ts'
import { startWorker } from './worker.ts'

if (!process.env.DATABASE_URL) {
  console.error('Standalone workers need a shared Postgres: set DATABASE_URL. With the embedded database, the API process runs the worker itself.')
  process.exit(1)
}

const database = await openDatabase({ url: process.env.DATABASE_URL })
const worker = startWorker(database.db, {
  retryScale: Number(process.env.RETRY_SCALE ?? 1),
  blockPrivateAddresses: process.env.ALLOW_PRIVATE_ENDPOINTS !== 'true' && process.env.NODE_ENV === 'production',
})
console.log('Wren worker started')

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    await worker.stop()
    await database.close()
    process.exit(0)
  })
}
