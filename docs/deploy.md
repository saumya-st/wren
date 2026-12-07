# Deploying Wren

The supported free setup is **Render** (one Docker web service: API, delivery worker and dashboard in one container) with **Neon** (Postgres). The repository already has everything Render needs: the [Dockerfile](../Dockerfile) and a [render.yaml](../render.yaml) Blueprint. You create two accounts and paste one connection string.

Free tiers change; check Render's and Neon's current limits before relying on them.

## 1. Create the database on Neon

1. Sign up at [neon.tech](https://neon.tech) and create a project. Name it `wren`, Postgres 17, region **AWS Asia Pacific (Singapore)** (or whichever is closest to you; keep Render in the same part of the world).
2. On the project dashboard, click **Connect** and copy the connection string. It looks like:

   ```
   postgresql://neondb_owner:<password>@ep-<name>.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require
   ```

   Either the pooled (`-pooler` in the host) or the direct string works. Wren keeps its own pool of 10 connections, so the direct one is enough.
3. Optional, to silence a warning from the Postgres driver at boot: change `sslmode=require` to `sslmode=verify-full`. The connection is verified against Neon's certificate either way.

You do not need to create tables. Wren creates them on first boot (see [How it starts](#how-it-starts)).

## 2. Create the web service on Render

1. Sign up at [render.com](https://render.com) with GitHub. The repository is private, so when Render asks, give it access to `saumya-st/wren` (or to all repositories).
2. In the dashboard choose **New → Blueprint**, pick the `wren` repository and the `main` branch. Render reads `render.yaml` and shows one service, `wren` (Docker, free, Singapore).
3. It asks for the one secret value, `DATABASE_URL`. Paste the Neon string from step 1.
4. Click **Apply**. The first build takes a few minutes (`npm ci`, then the dashboard build). When the deploy shows **Live**, the service is at `https://wren-<something>.onrender.com`; the exact URL is at the top of the service page.

Every push to `main` deploys again. Migrations that have already run are skipped.

### Settings the Blueprint applies

| Setting | Value | Why |
|---|---|---|
| Runtime | Docker, `./Dockerfile` | one image with the API, worker and built dashboard |
| Plan / region | free / singapore | change `region` in `render.yaml` to match Neon |
| Health check path | `/api/health` | runs `SELECT 1`; Render only switches traffic to a new deploy once it answers 200 |
| `DATABASE_URL` | asked for at creation | Neon connection string |
| `DEMO` | `on` | shows "Explore a live demo" on the sign-in page |
| `NODE_ENV` | `production` (set in the image) | secure cookies, security headers, private endpoint URLs refused |
| `PORT` | set by Render | the server listens on whatever Render provides |
| `PUBLIC_URL` | not set | falls back to `RENDER_EXTERNAL_URL`, which Render sets to the service's `https://….onrender.com` address |

Set `PUBLIC_URL` yourself only if you add a custom domain (Settings → Custom Domains), for example `PUBLIC_URL=https://wren.example.com`. It is the address the demo sandbox's endpoints point at, so it must be reachable from the internet.

Other settings (`EVENT_RETENTION_DAYS`, `WORKER`, …) are listed in [.env.example](../.env.example) and the README; the defaults suit this setup.

## How it starts

The container runs `node server/src/main.ts`, which:

1. Connects to `DATABASE_URL`.
2. Runs the migrations: every file in `server/migrations/` in name order, each inside a transaction, recorded in a `_migrations` table so it runs exactly once. A failed migration stops the boot, the health check never passes, and Render keeps the previous deploy serving.
3. Starts the delivery worker and the hourly clean-up (expired sessions, demo accounts older than 24 hours, events older than `EVENT_RETENTION_DAYS`).
4. Serves the API and the dashboard on `PORT`.

The log line `Wren on http://localhost:10000 (Postgres, worker on)` means it is up. If it says `embedded PGlite` instead, `DATABASE_URL` is missing and the data lives inside the container, where it is lost on every deploy and restart.

## 3. Check the deployment

From a clone of the repository:

```bash
npm run smoke -- https://wren-<something>.onrender.com
```

It checks `/api/health`, that `/` serves the dashboard, opens a demo sandbox and waits until a live event has been delivered to one of the sandbox receivers:

```
ok   /api/health
ok   dashboard served at /
ok   demo sandbox app_…
ok   live delivery succeeded (4 of 4 live events delivered after 1.9 s)
```

Then open the URL in a browser and click **Explore a live demo**.

## 4. Put the link in the README

The README has a placeholder: `**Live demo:** _link coming soon_` near the top, with a `TODO(deploy)` comment above it. Replace the placeholder with the Render URL, delete the comment, and push.

## What the free tier means for Wren

- **The service sleeps.** A free Render service stops after about 15 minutes without incoming requests, and the next visitor waits roughly a minute while it starts. The worker sleeps with it: deliveries and retries that fall due in the meantime are sent when it wakes, late but not lost, because the queue is in Postgres.
- **Neon scales to zero** after a few minutes without queries, and the first query afterwards takes a moment longer. Wren's connection pool replaces the connections Neon closes.
- **One instance.** The worker runs in the web process. To scale out, run more instances or `WORKER=off` web instances plus separate `npm run worker -w server` processes (a paid Render background worker); the `SKIP LOCKED` queue makes that safe.
- **Storage.** Demo accounts are deleted after 24 hours and events after 30 days, which keeps the database well inside Neon's free storage.

## Troubleshooting

| Symptom | Cause |
|---|---|
| Deploy never goes live, logs show a connection error | `DATABASE_URL` is wrong, or the Neon project was deleted. Fix it under the service's Environment tab; Render redeploys. |
| Log says `embedded PGlite` | `DATABASE_URL` is not set. |
| Demo endpoints show `… is a private address` | `PUBLIC_URL` points at localhost or a private network. Unset it on Render, or set it to the public address. |
| `SECURITY WARNING: The SSL modes 'prefer', 'require', and 'verify-ca' …` in the log | Harmless; use `sslmode=verify-full` in the connection string to remove it. |
| Render cannot see the repository | Give Render access to it under GitHub → Settings → Applications → Render. |

## Running the production build without Docker

The same steps the container takes, on any machine with Node.js 22.18+:

```bash
npm ci
npm run build                               # dashboard into web/dist
NODE_ENV=production DEMO=on npm start       # DATABASE_URL=… for Postgres, unset for embedded PGlite
npm run smoke                               # in another terminal
```

Run locally like this, the demo's receivers are on `localhost`, which production mode refuses as an endpoint, so the smoke test reports `localhost is a private address`. Add `ALLOW_PRIVATE_ENDPOINTS=true` for a local check; never set it on a public deployment. The CI `docker` job does exactly this against the built image on every push.
