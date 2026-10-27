#!/usr/bin/env node
// Send many events through a running Homing server to a receiver that fails
// at random, then report how many arrived, how fast, and whether any arrived twice.
//
//   RETRY_SCALE=0.001 npm start              # in one terminal: retries in milliseconds
//   node scripts/load-test.mjs --events 2000 --fail 0.2
import { createServer } from 'node:http'
import { parseArgs } from 'node:util'
import { verifyWebhook } from '../verify/src/index.js'

const { values } = parseArgs({
  options: {
    base: { type: 'string', default: 'http://localhost:3000' },
    events: { type: 'string', default: '1000' },
    fail: { type: 'string', default: '0.2' },
    concurrency: { type: 'string', default: '20' },
    timeout: { type: 'string', default: '120' },
  },
})
const BASE = values.base
const TOTAL = Number(values.events)
const FAIL_RATE = Number(values.fail)
const CONCURRENCY = Number(values.concurrency)

let secret = ''
const sentAt = new Map() // event id -> time the API accepted it
const deliveredAt = new Map() // event id -> time of the first 2xx we returned
let requests = 0
let failedOnPurpose = 0
let duplicates = 0
let badSignatures = 0

const receiver = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    requests++
    try {
      verifyWebhook(secret, req.headers, body)
    } catch {
      badSignatures++
      return res.writeHead(400).end()
    }
    if (Math.random() < FAIL_RATE) {
      failedOnPurpose++
      return res.writeHead(503).end('chaos')
    }
    const id = req.headers['webhook-id']
    if (deliveredAt.has(id)) duplicates++
    else deliveredAt.set(id, Date.now())
    res.writeHead(204).end()
  })
})
await new Promise((r) => receiver.listen(0, '127.0.0.1', r))
const receiverUrl = `http://127.0.0.1:${receiver.address().port}/hooks`

let cookie = ''
async function call(path, body, headers = {}) {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, ...headers },
    body: JSON.stringify(body),
  })
  const setCookie = res.headers.get('set-cookie')
  if (setCookie) cookie = setCookie.split(';')[0]
  const data = await res.json()
  if (!res.ok) throw new Error(`${path}: ${res.status} ${data.error}`)
  return data
}

await call('/api/auth/signup', { email: `load-${Date.now()}@example.com`, password: 'load-test-password' })
const { app, apiKey } = await call('/api/apps', { name: 'Load test' })
const endpoint = await call(`/api/apps/${app.id}/endpoints`, { url: receiverUrl })
secret = endpoint.secret

console.log(`Sending ${TOTAL} events to ${BASE}, ${CONCURRENCY} at a time; the receiver fails ${FAIL_RATE * 100}% of requests at random.`)
const started = Date.now()
let next = 0
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (next < TOTAL) {
      const n = next++
      const event = await call('/api/v1/events', { type: 'order.created', payload: { order: n } }, { authorization: `Bearer ${apiKey.key}`, 'idempotency-key': `order-${n}` })
      sentAt.set(event.id, Date.now())
    }
  }),
)
const ingestSeconds = (Date.now() - started) / 1000

const deadline = Date.now() + Number(values.timeout) * 1000
while (deliveredAt.size < TOTAL && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200))
const totalSeconds = (Date.now() - started) / 1000
receiver.close()

const stats = await (await fetch(`${BASE}/api/apps/${app.id}/stats`, { headers: { cookie } })).json()
const states = Object.entries(stats.deliveries).map(([s, n]) => `${n} ${s === 'pending' ? 'still retrying' : s}`).join(', ')

const latencies = [...deliveredAt].map(([id, at]) => at - sentAt.get(id)).filter((n) => !Number.isNaN(n)).sort((a, b) => a - b)
const pct = (p) => latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))] ?? 0

const rows = [
  ['Events sent', TOTAL],
  ['Delivered', `${deliveredAt.size} (${((deliveredAt.size / TOTAL) * 100).toFixed(2)}%)`],
  ['Requests to receiver', `${requests} (${failedOnPurpose} failed on purpose)`],
  ['Final delivery states', states],
  ['Duplicate deliveries', duplicates],
  ['Bad signatures', badSignatures],
  ['Ingest rate', `${Math.round(TOTAL / ingestSeconds)} events/s`],
  ['Send to delivery, p50', `${pct(50)} ms`],
  ['Send to delivery, p95', `${pct(95)} ms`],
  ['Send to delivery, max', `${latencies.at(-1) ?? 0} ms`],
  ['Total time', `${totalSeconds.toFixed(1)} s`],
]
console.log()
for (const [k, v] of rows) console.log(`  ${k.padEnd(24)} ${v}`)
process.exit(deliveredAt.size === TOTAL && badSignatures === 0 ? 0 : 1)
