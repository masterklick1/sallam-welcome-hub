<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `get_connector_setup_url` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## SALLAM imported client
- Keep the supplied source tree under `sallam/` intact, including original entry points and configuration, to preserve the imported client without replacing the platform runtime.
- Mount `sallam/src/App.tsx` only through a lazy browser-only boundary because its stores and SDK use browser globals.
- `scripts/sallam-adapter.ts` resolves original source aliases and disables legacy Tinode, bot and availability requests at compilation; keep these safeguards until a new SALLAM service is explicitly authorized.
- Compile the original Tailwind v3 styles separately with the aliased legacy compiler; never convert the original design to Tailwind v4.
- Use the platform's pinned TanStack runtime; original Vite configuration is retained as source documentation, not as the active host configuration.
- Check original client types with `tsconfig.sallam.json`; original unused imports are tolerated, but strict type checking remains enabled.
- The realtime gateway (`backend/worker/src/lib/sallam-user-gateway.ts`) relays a message or read event to recipients before storing it once the session's access to that conversation is confirmed, and stores it with one SQL statement from `realtime-store.ts` that re-validates everything; keep the database off the delivery path so latency to the database never delays delivery.
- "Typing" and online state travel only through the Durable Objects and are never written to the database; they are allowed only in a conversation the session already has a confirmed access snapshot for, so they add no database load and leak nothing to non-members.
- Database changes go in `prisma/migrations` and are applied by the deploy workflow (`prisma migrate deploy`, secret `SALLAM_DATABASE_URL`) before the Worker is deployed; never rely on a table the workflow has not created. The deploy runs `backend/worker/scripts/apply-database-changes.mjs`, which records hand-applied migrations as applied, compares row counts before and after, and blocks the deploy on any loss; new migrations must only add (idempotent `IF NOT EXISTS`).
