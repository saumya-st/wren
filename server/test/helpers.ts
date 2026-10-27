import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { openDatabase, type Database } from '../src/db/index.ts'
import { apps, endpoints, users } from '../src/db/schema.ts'
import { newId } from '../src/ids.ts'
import { newSigningSecret } from '../src/signing.ts'

/** A fresh in-memory Postgres (PGlite) with the schema applied. */
export async function testDatabase(): Promise<Database> {
  return openDatabase()
}

export async function seedApp(database: Database) {
  const userId = newId('usr')
  const appId = newId('app')
  await database.db.insert(users).values({ id: userId, email: `${userId}@example.com`, passwordHash: 'x' })
  await database.db.insert(apps).values({ id: appId, userId, name: 'Acme Payments' })
  return { userId, appId }
}

export async function addEndpoint(database: Database, appId: string, url: string, eventTypes: string[] = []) {
  const [endpoint] = await database.db
    .insert(endpoints)
    .values({ id: newId('ep'), appId, url, secret: newSigningSecret(), eventTypes })
    .returning()
  return endpoint
}

export interface Received {
  headers: IncomingHttpHeaders
  body: string
}

/**
 * A local HTTP server standing in for a customer's webhook receiver.
 * `respond` decides the status code for each request, in order.
 */
export async function receiver(respond: (n: number) => number | 'hang' = () => 200) {
  const received: Received[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      received.push({ headers: req.headers, body })
      const status = respond(received.length)
      if (status === 'hang') return
      res.writeHead(status, { 'content-type': 'text/plain' }).end(`status ${status}`)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/webhooks`,
    received,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}
