#!/usr/bin/env node
// Check a running Wren end to end: health, dashboard, a demo sandbox, and a
// live delivery that actually reaches one of the sandbox receivers.
//
//   node scripts/smoke.mjs                              # http://localhost:3000
//   node scripts/smoke.mjs https://wren.onrender.com    # a deployment (needs DEMO=on)

const BASE = (process.argv[2] ?? process.env.WREN_URL ?? 'http://localhost:3000').replace(/\/$/, '')
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS ?? 60_000)

let cookie = ''
const fail = (message) => {
  console.error(`FAIL ${message}`)
  process.exit(1)
}
const ok = (message) => console.log(`ok   ${message}`)

async function call(path, init = {}) {
  const res = await fetch(BASE + path, { ...init, headers: { 'content-type': 'application/json', cookie, ...init.headers } })
  const setCookie = res.headers.get('set-cookie')
  if (setCookie) cookie = setCookie.split(';')[0]
  return res
}

console.log(`Smoke test against ${BASE}`)

const health = await call('/api/health').catch((err) => fail(`/api/health unreachable: ${err.message}`))
if (!health.ok) fail(`/api/health returned ${health.status}`)
ok('/api/health')

const page = await call('/')
if (!page.ok || !(await page.text()).includes('<div id="root">')) fail('/ does not serve the dashboard (was web/dist built?)')
ok('dashboard served at /')

const config = await (await call('/api/config')).json()
if (!config.demo) fail('the demo is off; start the server with DEMO=on')

const started = Date.now()
const demo = await call('/api/demo', { method: 'POST', body: '{}' })
if (demo.status !== 201) fail(`POST /api/demo returned ${demo.status}: ${await demo.text()}`)
const { appId } = await demo.json()
ok(`demo sandbox ${appId}`)

// The sandbox comes with a day of simulated history plus a few events sent for real
// when it is created. Wait for one of those live events to be delivered.
const live = (events) => events.filter((e) => Date.parse(e.createdAt) >= started - 5_000)
let events = []
while (Date.now() - started < TIMEOUT_MS) {
  events = live(await (await call(`/api/apps/${appId}/events`)).json())
  const delivered = events.filter((e) => e.deliveries.succeeded)
  if (delivered.length) {
    ok(`live delivery succeeded (${delivered.length} of ${events.length} live events delivered after ${((Date.now() - started) / 1000).toFixed(1)} s)`)
    process.exit(0)
  }
  await new Promise((r) => setTimeout(r, 1_000))
}

// Say why, using the attempt log of the first live event.
if (events.length) {
  const detail = await (await call(`/api/apps/${appId}/events/${events[0].id}`)).json()
  const errors = [...new Set(detail.deliveries.map((d) => `${d.endpointUrl}: ${d.lastError ?? d.status}`))]
  fail(`no live delivery succeeded within ${TIMEOUT_MS / 1000} s\n     ${errors.join('\n     ')}`)
}
fail(`the demo sent no live events within ${TIMEOUT_MS / 1000} s`)
