#!/usr/bin/env node
// Fill a running Wren server with a demo account and live traffic, so the
// dashboard has something to show. Start the server first (npm run dev), then:
//
//   npm run demo
//
// Sign in to the dashboard with the demo account below.
import { createServer } from 'node:http'

export const DEMO_EMAIL = 'demo@wren.test'
export const DEMO_PASSWORD = 'wren-demo-password'

const BASE = process.env.WREN_URL ?? 'http://localhost:3000'
let cookie = ''

async function call(path, { body, method, headers } = {}) {
  const res = await fetch(BASE + path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { 'content-type': 'application/json', cookie, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const setCookie = res.headers.get('set-cookie')
  if (setCookie) cookie = setCookie.split(';')[0]
  const data = await res.json().catch(() => null)
  return { ok: res.ok, status: res.status, data }
}

// Three receivers: one healthy, one that fails a third of the time, and one that is down.
function receiver(failRate, latency) {
  const server = createServer((req, res) => {
    req.resume()
    req.on('end', () =>
      setTimeout(() => (Math.random() < failRate ? res.writeHead(500).end('upstream error') : res.writeHead(200).end('ok')), Math.random() * latency),
    )
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)))
}
const healthy = await receiver(0, 120)
const flaky = await receiver(0.35, 400)

const credentials = { email: DEMO_EMAIL, password: DEMO_PASSWORD }
if (!(await call('/api/auth/login', { body: credentials })).ok) {
  const signup = await call('/api/auth/signup', { body: credentials })
  if (!signup.ok) throw new Error(`Could not create the demo account: ${signup.data?.error}`)
}

let apps = (await call('/api/apps')).data
let app = apps.find((a) => a.name === 'Acme Payments')
let key
if (app) {
  key = (await call(`/api/apps/${app.id}/keys`, { body: {} })).data.key
} else {
  const created = (await call('/api/apps', { body: { name: 'Acme Payments' } })).data
  app = created.app
  key = created.apiKey.key
  await call(`/api/apps/${app.id}/endpoints`, { body: { url: `${healthy}/billing`, description: 'Billing service', eventTypes: ['payment.*', 'refund.*'] } })
  await call(`/api/apps/${app.id}/endpoints`, { body: { url: `${flaky}/analytics`, description: 'Analytics (flaky)' } })
  await call(`/api/apps/${app.id}/endpoints`, { body: { url: 'http://127.0.0.1:59999/offline', description: 'Old CRM (offline)', eventTypes: ['customer.*'] } })
}
// Endpoints from an earlier run point at receivers that no longer exist; point them at this run's.
for (const e of (await call(`/api/apps/${app.id}/endpoints`)).data) {
  if (e.url.endsWith('/billing')) await call(`/api/apps/${app.id}/endpoints/${e.id}`, { method: 'PATCH', body: { url: `${healthy}/billing` } })
  if (e.url.endsWith('/analytics')) await call(`/api/apps/${app.id}/endpoints/${e.id}`, { method: 'PATCH', body: { url: `${flaky}/analytics` } })
}

const TYPES = ['payment.succeeded', 'payment.succeeded', 'payment.failed', 'refund.created', 'customer.created', 'order.shipped']
let n = 0
console.log(`Demo running. Open the dashboard and sign in as ${DEMO_EMAIL}. Ctrl+C to stop.`)
setInterval(async () => {
  n++
  const type = TYPES[Math.floor(Math.random() * TYPES.length)]
  const payload = { id: `ord_${1000 + n}`, amount: Math.round(Math.random() * 5000) + 99, currency: 'INR' }
  try {
    await call('/api/v1/events', { body: { type, payload }, headers: { authorization: `Bearer ${key}`, 'idempotency-key': `demo-${Date.now()}-${n}` } })
  } catch {
    // The server is restarting (npm run dev reloads on every save); try again on the next tick.
  }
}, 1500)
