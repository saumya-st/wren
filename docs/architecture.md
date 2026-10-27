# Architecture

Homing delivers webhooks. An application sends it an event once; Homing delivers that event to every subscribed endpoint, signs each request, retries failures on a schedule, and keeps a record of every attempt.

```
 your app ──POST /api/v1/events──► API ──one transaction──► events + deliveries (Postgres)
                                                                    │
                                     ┌──────────── claim due rows (FOR UPDATE SKIP LOCKED)
                                     ▼
                                  workers ──signed POST──► customer endpoints
                                     │
                       record attempt, then succeed, retry later, or give up
                                     │
                                     ▼
                         dashboard: delivery log, replay, success rate, latency
```

## Guarantees

- **At-least-once delivery.** An event is stored before the API answers, and a delivery is only marked done after the endpoint returns a 2xx. Receivers should treat the `webhook-id` header as an idempotency key.
- **No duplicate events.** Senders may pass an idempotency key; a repeated key returns the original event instead of creating a new one.
- **One slow endpoint cannot stall the rest.** Every request has a timeout, workers run deliveries concurrently, and a claimed delivery is leased for a fixed time.
- **Crash safety.** If a worker dies mid-delivery, its lease expires and another worker picks the delivery up again.

## Data model

| Table | Holds |
|---|---|
| `users`, `sessions` | dashboard accounts; passwords hashed with scrypt, sessions in an httpOnly cookie |
| `apps` | a sender, e.g. "Acme Payments"; everything below belongs to one app |
| `api_keys` | keys an app uses to send events; only a SHA-256 hash is stored |
| `endpoints` | a URL, its signing secret, which event types it wants, enabled or not |
| `events` | type, JSON payload, optional idempotency key (unique per app) |
| `deliveries` | one row per event and endpoint: status, attempt count, next attempt time, lease |
| `attempts` | one row per HTTP try: status code, duration, truncated response or error |

## The queue is a table

Deliveries live in Postgres, and workers claim them with `SELECT ... FOR UPDATE SKIP LOCKED`. Many workers can poll at once without taking the same row, and an event and its deliveries are written in **one transaction**, so there is never an event without deliveries or a delivery without its event. A separate broker such as Redis would add a second system to run and a window where the database and the queue disagree.

Delivery states:

```
pending ──claim──► delivering ──2xx──► succeeded
   ▲                   │
   └── retry later ◄───┤ (error, timeout, non-2xx; attempts left)
                       └──► failed (no attempts left, or 410 Gone)
```

## Retry schedule

Attempts run immediately, then after 5 seconds, 5 minutes, 30 minutes, 2 hours, 5 hours, 10 hours and 10 hours: 8 attempts over about a day. Each wait gets up to 10% random jitter so a recovering endpoint is not hit by every queued delivery at the same second. A `410 Gone` response stops retries and disables the endpoint.

## Signing

Requests follow the [Standard Webhooks](https://www.standardwebhooks.com/) specification:

```
webhook-id:        msg_2b6f...            (the event id; stable across retries)
webhook-timestamp: 1767052800             (seconds)
webhook-signature: v1,<base64 HMAC-SHA256 of "id.timestamp.body">
```

Receivers check the signature with a constant-time comparison and reject timestamps more than five minutes old, which stops replayed requests. The `verify/` package does this in one call.

## Components

```
server/   Hono API, delivery worker, Drizzle schema and migrations
web/      React dashboard (Vite, TanStack Query, Tailwind)
verify/   tiny library receivers use to check signatures
scripts/  chaos receiver and load test
```

The worker runs inside the API process by default, which is all a small deployment needs. With real Postgres it can also run as separate processes (`npm run worker`), as many as the load needs.

## Development database

`npm run dev` uses PGlite, Postgres compiled to WebAssembly, stored in `.data/`. Nothing to install. Setting `DATABASE_URL` switches to a real Postgres server with the same schema and the same queries.
