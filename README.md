# Wren

[![CI](https://github.com/saumya-st/wren/actions/workflows/ci.yml/badge.svg)](https://github.com/saumya-st/wren/actions/workflows/ci.yml) ![license: MIT](https://img.shields.io/badge/license-MIT-blue)

**Webhooks that always find their way.**

Wren is a webhook delivery service. Your app sends it an event once; Wren delivers it to every subscribed endpoint, signs each request, retries failures for about a day with backoff, and keeps a log of every attempt that you can inspect and replay.

It is the piece that payment providers, Git hosts and SaaS products build so their customers reliably receive "payment succeeded" or "order shipped" notifications, even when a customer's server is down.

<!-- TODO(deploy): replace "link coming soon" with the Render URL once it is live. Steps: docs/deploy.md -->
**Live demo:** _link coming soon_. Click "Explore a live demo" for a private sandbox with a day of traffic, a flaky endpoint, one that is down and one that returned `410 Gone`. No sign-up needed.

![The overview of a demo sandbox: events, success rate, latency and attempts per hour](docs/screenshots/overview.png)

## Measured, not promised

A chaos test sends events through the real API to a receiver that fails requests at random, then checks what arrived. On a laptop, with the embedded database and the retry schedule shrunk a thousandfold so a day of retries takes under two minutes:

| Receiver fails | Events | Delivered | Duplicates | Bad signatures | Send → delivered, p50 / p95 |
|---|---|---|---|---|---|
| 20% of requests | 2,000 | **2,000 (100%)** | 0 | 0 | 1.7 s / 3.9 s |
| 50% of requests | 1,000 | **991 (99.1%)** | 0 | 0 | 3.0 s / 15.9 s |

On a real Postgres 17 server (the CI job, on a GitHub Actions runner), the 20% test delivered **2,000 of 2,000** with no duplicates, at **426 events per second** ingest and 1.7 s / 3.3 s p50 / p95.

In the 50% run, the 9 undelivered events each received all 8 attempts and got a `503` every time, which is what happens when a coin lands tails 8 times in a row (expected about 4 in 1,000). They sit in the dashboard as failed, ready to replay. Ingest ran at about 240 events per second on the embedded database.

Reproduce it:

```bash
RETRY_SCALE=0.001 npm start                        # terminal 1
npm run load-test -- --events 2000 --fail 0.2      # terminal 2
```

CI runs the same load test against a real Postgres server on every push.

## What it does

- **One API call to send.** `POST /api/v1/events` with an API key. An `Idempotency-Key` header makes retries from your side safe: the same key returns the original event.
- **Fan-out with filters.** Each endpoint subscribes to exact types (`refund.created`), prefixes (`payment.*`) or everything.
- **Signed requests.** HMAC-SHA256 in the [Standard Webhooks](https://www.standardwebhooks.com/) format, with timestamps that stop replays. Receivers verify with one call to [`wren-verify`](verify/).
- **Retries that respect the receiver.** 8 attempts over about 28 hours (immediately, 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 10 h) with jitter, a 10-second timeout per request, and `410 Gone` disabling an endpoint at once.
- **A delivery log.** Every attempt's status code, duration and response body, plus one-click replay.
- **A dashboard.** Success rate, p50/p95 latency, attempts per hour, events filtered by delivery status, endpoints with secret rotation, and API keys that are shown once and stored hashed.
- **Safe to run in public.** Endpoint URLs are checked again after DNS resolution, at connection time, so no name can point the worker at localhost, a private network or cloud metadata. Sign-ups and logins are rate limited, and old events are deleted after 30 days.

## How it works

```
 your app ──POST /api/v1/events──► API ──one transaction──► events + deliveries (Postgres)
                                                                    │
                                     ┌──────────── claim due rows (FOR UPDATE SKIP LOCKED)
                                     ▼
                                  workers ──signed POST──► customer endpoints
                                     │
                       record attempt, then succeed, retry later, or give up
```

- **The queue is a Postgres table.** The event and its deliveries are written in one transaction, so there is never an event without deliveries. Workers claim rows with `SKIP LOCKED`, so any number of them can run without taking the same delivery.
- **Leases, not long locks.** A claimed delivery is leased, not locked for the length of an HTTP call; if a worker dies, the lease runs out and another worker picks it up.
- **At-least-once.** A delivery is done only after a 2xx. Receivers deduplicate on the `webhook-id` header, which stays the same across retries.

<table>
<tr>
<td><img src="docs/screenshots/events.png" alt="The event log, with each event's deliveries marked succeeded, retrying or failed"></td>
<td><img src="docs/screenshots/event-detail.png" alt="One event: its payload, and every attempt per endpoint with status code, duration and response"></td>
</tr>
<tr>
<td align="center">The event log, filtered by delivery status</td>
<td align="center">Every attempt, with the receiver's answer</td>
</tr>
</table>

[docs/architecture.md](docs/architecture.md) has the data model and states; [docs/decisions.md](docs/decisions.md) explains ten design choices, including why Postgres instead of Redis and what the load test made faster.

## Run it

Needs Node.js 22.18 or newer. Nothing else: development uses an embedded Postgres (PGlite) stored in `.data/`.

```bash
git clone https://github.com/saumya-st/wren.git
cd wren
npm install
npm run dev          # API on :3000, dashboard on http://localhost:5173
npm run demo         # optional: a demo account with live traffic (see scripts/demo.mjs)
```

Send an event (create an app in the dashboard to get a key):

```bash
curl -X POST http://localhost:3000/api/v1/events \
  -H "Authorization: Bearer wk_live_..." \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-1042" \
  -d '{"type": "payment.succeeded", "payload": {"orderId": 1042, "amount": 499}}'
```

Receive it:

```js
import { verifyWebhook } from 'wren-verify'

app.post('/webhooks', express.raw({ type: 'application/json' }), (req, res) => {
  const event = verifyWebhook(process.env.WREN_SECRET, req.headers, req.body) // throws if forged or stale
  res.sendStatus(204)
})
```

### Production

**Free hosting:** [docs/deploy.md](docs/deploy.md) deploys Wren to Render with a Neon database using the [render.yaml](render.yaml) Blueprint. You create the two accounts and paste one connection string; `npm run smoke -- https://your-url` then checks the deployment end to end.

The [Dockerfile](Dockerfile) builds one image with the API, the worker and the dashboard. Give it a Postgres database (any host works, such as Neon or Supabase) and deploy it anywhere that runs containers:

```bash
docker build -t wren .
docker run -p 3000:3000 -e DATABASE_URL=postgres://... -e DEMO=on wren
```

Or without Docker:

```bash
npm run build                                          # builds the dashboard into web/dist
DATABASE_URL=postgres://... NODE_ENV=production npm start
DATABASE_URL=postgres://... WORKER=off npm start       # or: API only...
DATABASE_URL=postgres://... npm run worker -w server   # ...plus as many workers as you need
```

Migrations run on start. `GET /api/health` checks the database for load balancers. In production the server serves the dashboard too, sends cookies only over HTTPS, sets security headers, and refuses endpoints on localhost or private networks.

| Variable | Default | |
|---|---|---|
| `DATABASE_URL` | embedded database in `.data/` | Postgres connection string |
| `PORT` | `3000` | |
| `DEMO` | on in development | `on` shows "Explore a live demo"; demo accounts are deleted after 24 hours |
| `PUBLIC_URL` | `RENDER_EXTERNAL_URL` on Render, else taken from the request | public address, used for the demo's test receivers |
| `WORKER` | on | `off` to run workers as separate processes |
| `EVENT_RETENTION_DAYS` | `30` | events older than this are deleted |

[.env.example](.env.example) lists every setting.

## API

| Method | Path | Auth | |
|---|---|---|---|
| `POST` | `/api/v1/events` | API key | send an event: `{type, payload, idempotencyKey?}` |
| `GET` | `/api/v1/events/:id` | API key | delivery status of an event |
| `GET POST` | `/api/apps` | session | list or create apps |
| `GET POST PATCH DELETE` | `/api/apps/:app/endpoints[/:id]` | session | manage endpoints |
| `POST` | `/api/apps/:app/endpoints/:id/rotate-secret` | session | new signing secret |
| `GET POST DELETE` | `/api/apps/:app/keys[/:id]` | session | API keys |
| `GET` | `/api/apps/:app/events[/:id]` | session | event log (`?status=failed`, `?before=` to page) and attempt detail |
| `POST` | `/api/apps/:app/deliveries/:id/replay` | session | deliver an event again |
| `GET` | `/api/apps/:app/stats` | session | last 24 hours |
| `GET` | `/api/health` | none | database reachable |

## Project layout

```
server/   Hono API, delivery worker, SQL migrations, Drizzle schema
web/      React dashboard (Vite, TanStack Query, Tailwind)
verify/   zero-dependency signature check for receivers
scripts/  demo traffic, the chaos load test and a deployment smoke test
docs/     architecture, design decisions and deployment
```

## Tests

```bash
npm test
```

37 tests run against a real (embedded) Postgres and real HTTP receivers: delivery and signing, retries and backoff, giving up after 8 attempts, `410 Gone`, timeouts, refused connections, two workers never claiming the same row, recovery after a worker dies mid-delivery, replay, idempotency, partial endpoint updates, access control between users, CSRF protection, endpoint URL checks before and after DNS, retention, the demo sandbox, and the verify library accepting exactly what the worker sends.

CI also runs the load test against a real Postgres server, and builds the Docker image, starts it and waits for a demo event to be delivered (`npm run smoke`).

## Roadmap

- Postgres `LISTEN/NOTIFY` so standalone workers wake instantly too.
- Per-endpoint circuit breaker and rate limits.
- Archive events to object storage before retention deletes them.

## License

[MIT](LICENSE)
