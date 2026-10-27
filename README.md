# Wren

[![CI](https://github.com/saumya-st/wren/actions/workflows/ci.yml/badge.svg)](https://github.com/saumya-st/wren/actions/workflows/ci.yml) ![license: MIT](https://img.shields.io/badge/license-MIT-blue)

**Webhooks that always find their way.**

Wren is a webhook delivery service. Your app sends it an event once; Wren delivers it to every subscribed endpoint, signs each request, retries failures for about a day with backoff, and keeps a log of every attempt that you can inspect and replay.

It is the piece that payment providers, Git hosts and SaaS products build so their customers reliably receive "payment succeeded" or "order shipped" notifications, even when a customer's server is down.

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
- **A dashboard.** Success rate, p50/p95 latency, attempts per hour, endpoints with secret rotation, and API keys that are shown once and stored hashed.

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

```bash
npm run build                                          # builds the dashboard into web/dist
DATABASE_URL=postgres://... NODE_ENV=production npm start
DATABASE_URL=postgres://... WORKER=off npm start       # or: API only...
DATABASE_URL=postgres://... npm run worker -w server   # ...plus as many workers as you need
```

In production the server serves the dashboard too, sends cookies only over HTTPS, and refuses endpoint URLs that point at localhost or private networks.

## API

| Method | Path | Auth | |
|---|---|---|---|
| `POST` | `/api/v1/events` | API key | send an event: `{type, payload, idempotencyKey?}` |
| `GET` | `/api/v1/events/:id` | API key | delivery status of an event |
| `GET POST` | `/api/apps` | session | list or create apps |
| `GET POST PATCH DELETE` | `/api/apps/:app/endpoints[/:id]` | session | manage endpoints |
| `POST` | `/api/apps/:app/endpoints/:id/rotate-secret` | session | new signing secret |
| `GET POST DELETE` | `/api/apps/:app/keys[/:id]` | session | API keys |
| `GET` | `/api/apps/:app/events[/:id]` | session | event log and attempt detail |
| `POST` | `/api/apps/:app/deliveries/:id/replay` | session | deliver an event again |
| `GET` | `/api/apps/:app/stats` | session | last 24 hours |

## Project layout

```
server/   Hono API, delivery worker, SQL migrations, Drizzle schema
web/      React dashboard (Vite, TanStack Query, Tailwind)
verify/   zero-dependency signature check for receivers
scripts/  demo traffic and the chaos load test
docs/     architecture and design decisions
```

## Tests

```bash
npm test
```

31 tests run against a real (embedded) Postgres and real HTTP receivers: delivery and signing, retries and backoff, giving up after 8 attempts, `410 Gone`, timeouts, refused connections, two workers never claiming the same row, recovery after a worker dies mid-delivery, replay, idempotency, partial endpoint updates, access control between users, CSRF protection, endpoint URL checks, and the verify library accepting exactly what the worker sends.

## Roadmap

- Postgres `LISTEN/NOTIFY` so standalone workers wake instantly too.
- Per-endpoint circuit breaker and rate limits.
- Check the resolved IP address of endpoints at connection time.
- Event retention and archiving.

## License

[MIT](LICENSE)
