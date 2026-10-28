# Design decisions

## 1. Postgres is the queue

Deliveries are rows, and workers claim them with `FOR UPDATE SKIP LOCKED`. The alternative, Redis with a job library, means two systems that can disagree: an event saved in Postgres whose job never reached Redis, or a job for an event whose transaction rolled back. With one database, the event and its deliveries commit together or not at all. Postgres handles thousands of claims per second this way, which is far beyond what a single team's webhooks need. If it ever stopped being enough, the claim query is the only piece to replace.

## 2. At-least-once, not exactly-once

Exactly-once delivery over HTTP is impossible: if the receiver processes a request and the connection drops before the response arrives, the sender cannot know it succeeded. Wren retries in that case, so a receiver may see an event twice. Every request carries the same `webhook-id` on every retry, so receivers can deduplicate. The load tests count duplicates and saw none, because duplicates need a lost response, which the test receiver never produces.

## 3. Leases instead of locks held during the request

A worker marks a delivery `delivering` with a lease time and commits immediately; it does not hold a database lock for the length of an HTTP call. A slow endpoint therefore never pins a connection, and if the worker dies, the lease expires and another worker retries the delivery.

## 4. Standard Webhooks signatures

Requests are signed exactly as the open [Standard Webhooks](https://www.standardwebhooks.com/) specification describes, so receivers can use any compatible library, not only `wren-verify`. The signed content includes the timestamp, and receivers reject old timestamps, which stops captured requests from being replayed.

## 5. Store hashes of secrets that only need checking

API keys and session tokens are only ever compared, so only their SHA-256 hashes are stored; a database leak does not leak working keys. Endpoint signing secrets are different: Wren needs the real value to sign requests, so it keeps them.

## 6. Retries spread over a day, with jitter

The schedule (immediately, 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 10 h) rides out both brief blips and a receiver that is down for a working day. Up to 10% random jitter stops every queued delivery from retrying at the same second when a receiver comes back. A `410 Gone` ends retries at once and disables the endpoint.

## 7. Embedded Postgres for development

PGlite is Postgres compiled to WebAssembly. `npm run dev` stores data in `.data/` with nothing to install, and tests get a fresh in-memory database each, so they run the real SQL, including `SKIP LOCKED` and `percentile_cont`, instead of a mock. Production points `DATABASE_URL` at a real server; the code paths are the same.

## 8. Hand-written SQL migrations

The schema lives in plain `.sql` files applied in order by a 30-line runner. The Drizzle schema in TypeScript mirrors them for typed queries. Generating migrations would add a tool to run and review; for a schema this size, reading the SQL is simpler.

## 9. Fix the slow paths the load test found

The first load test managed 60 events per second with a 4-second median delay. Three changes, each measured:

| Change | Why |
|---|---|
| Cache API-key lookups for 30 seconds | every request was writing `last_used_at` |
| Wake the worker when the API queues deliveries | it was sleeping up to 500 ms between polls |
| Load a batch's events and endpoints in two queries | it was running two queries per delivery (the N+1 problem) |

Ingest rose to about 240 events per second on the embedded database, and the median delay fell to under 2 seconds.

## 10. Block private endpoint URLs in production

A webhook service makes HTTP requests to URLs its users choose, which makes it a classic target for server-side request forgery: pointing an endpoint at `http://169.254.169.254/` to read cloud credentials, or at internal services. Outside development, Wren rejects localhost, private ranges, link-local addresses and internal hostnames. It checks twice: the URL as written when an endpoint is saved, and every resolved address when the worker connects, through a DNS lookup hook on the HTTP client. The second check is the one that matters, because a public hostname can resolve to `127.0.0.1`, and its DNS record can be changed after the endpoint was saved (DNS rebinding). IPv4 addresses written as IPv6 (`::ffff:7f00:1`) are unwrapped first.
