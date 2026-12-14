# SALLAM API Worker

This is an isolated Cloudflare Worker package. It does not alter the Lovable/TanStack web build.

## Local checks

Use Node.js 22.18+ and npm:

```bash
cd backend/worker
npm install
npm run typecheck
npm test
DATABASE_URL='postgresql://user:password@localhost:5432/sallam' npm run prisma:validate
```

Copy `.dev.vars.example` to `.dev.vars` only after a real local PostgreSQL connection is available. Never commit `.dev.vars`.

## Current endpoints

- `GET /health`: process-level health check.
- `GET /ready`: deliberately returns 503 until a real database adapter and connectivity check are implemented.
- `/api/v1/*`: deliberately returns 501 until individual routes are implemented.

## Email verification (Resend)

The registration endpoint uses the Resend provider when the Worker secret `RESEND_API_KEY` is configured. The default sender is `SALLAM <auth@sallam.masterklick.co>`; it can be overridden with the non-secret `RESEND_FROM_EMAIL` variable.

For local development, copy `.dev.vars.example` to `.dev.vars` and set a Resend test key there. Never commit `.dev.vars`.

For a deployed Worker, add the API key as a Cloudflare Worker secret (never as a GitHub variable or committed file):

```bash
npx wrangler secret put RESEND_API_KEY
```

Then set the optional sender using Worker vars if needed. The key is not required to run health checks, but registration remains fail-closed until it is configured.

## Deployment boundary

No Worker has been deployed. No Cloudflare resource, database, domain, secret, or paid service has been created. Configure real secrets only through Cloudflare's secret store after the account and database are explicitly connected.

## Prisma

The shared data model is at `../../prisma/schema.prisma`. Prisma CLI configuration and migration files are kept in the Worker package / shared schema paths. The first migration must be generated and reviewed against the selected real PostgreSQL provider before it is applied.
