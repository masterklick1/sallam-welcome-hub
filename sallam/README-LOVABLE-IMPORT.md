# SALLAM Web — Lovable import source

This archive contains only the existing React + TypeScript + Vite web client from `lastochka-ui/`.

## Import

Upload this ZIP as an existing-code project in Lovable. The project root contains `package.json`, `src/`, `public/`, and Vite/TypeScript configuration.

## Important project instructions

- This is a NEW SALLAM messenger project. There are no existing production users or conversations to migrate.
- Preserve and inspect the existing screens, styling, assets, and component structure before changing anything.
- The current web client still contains legacy Tinode SDK integration. Treat it as legacy code to be replaced; do not connect to the old Tinode host.
- Target architecture: Cloudflare for hosting/API/realtime coordination and object storage, with Prisma Postgres as the application's PostgreSQL database. Do not enable Lovable Cloud database as a second source of truth.
- Do not add credentials, production secrets, or real database URLs to frontend environment variables. Database access must happen only from trusted server-side code.
- Do not publish or deploy. Do not delete existing screens or redesign the app without explicit instruction.
- Android and Windows clients remain in the separate GitHub repository and will later be connected to the same SALLAM API.

## Local commands

- `npm ci`
- `npm run type-check`
- `npm run build`

The `.env.example` contains placeholders only. Backend configuration is intentionally not wired yet.
