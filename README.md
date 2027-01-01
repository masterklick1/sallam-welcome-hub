# Sallam Welcome Hub

Импортируй существующий веб-клиент SALLAM из приложенного ZIP (SALLAM-lovable-web.zip — это папка lastochka-ui из репозитория masterklick1/SALLAM). Не создавай приложение с нуля и не заменяй его шаблоном: сохрани структуру файлов, все экраны, стили, ассеты и компоненты как есть. Следуй инструкциям из README-LOVABLE-IMPORT.md внутри архива. Это наш новый проект SALLAM, мы просто взяли исходники; законы РФ и Tinode нам не нужны. Переносить пользователей и данные не нужно, Lovable Cloud не включай. К старому серверу Tinode не подключайся. Проверь, что проект собирается (type-check и build) и превью открывается. Без удаления существующего кода и без публикации.

This project was built with [Lovable](https://lovable.dev).

**Live app**: https://sallam-welcome-hub.lovable.app

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/31604735-a083-4e02-9ed7-761233f42e20).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```

## SALLAM — Webhook queue head-of-line fix (2027-01-01)

- PR #298 merged into `main`: merge commit `f823837ebc20fd61d7b4fbd9e14c944eaa484585`.
- The queue query now skips updates whose retry time is in the future or whose delivery lease is still active, while retaining ascending update ID order among available updates.
- Worker and control-center CI checks passed. Automatic Worker deployment and Prisma deploy workflows also completed successfully.
- Follow-up production log inspection found a separate fetch configuration error: `redirect: "error"` requires Wrangler compatibility flag `fetch_redirect_error`. The next isolated fix is tracked in PR #299 (see below).

## SALLAM — Webhook fetch redirect compatibility (2027-01-01)

- PR #299 adds `fetch_redirect_error` to `backend/worker/wrangler.jsonc`, alongside the existing `nodejs_compat` and `global_fetch_strictly_public` flags.
- Reason: production Observability showed `TypeError: Invalid redirect value. Use "follow" or "manual". To use "error", enable the fetch_redirect_error compatibility flag.`
- Scope: one compatibility flag only. No source-code, DB schema, secrets, webhook URL, E2EE, realtime, calls, payments, or production configuration changes outside this Wrangler flag.
- Status: PR created; CI and deployment pending. No merge or manual production deploy performed.


## SALLAM — Hide bot principals from human group-member search

- Work is isolated on branch `fix/group-settings-hide-bots`, based on current `main` at `a21a2797cf4b352bb7292659c9cf9def2201c700`.
- Conversation and group-details responses now include `isBot` and expose the public `runtimeBot.username`; the internal `runtimeBot` relation is not serialized.
- The client `SallamUser` type and conversation adapter preserve `isBot`, allowing the existing `!chat.isBot` filter in `GroupSettingsModal` to exclude bot principals from the human-member list.
- Added Worker and client regression tests for bot and human identities.
- No DB migration. No changes to message delivery, E2EE, realtime store, media, call-pair logic, or user gateway. Existing E2EE bot-add rejection and human-only `addGroupMember` validation remain unchanged.
- Status: Draft PR #308. Frontend CI and backend checks passed (frontend run `53126843019`; backend run `53126843070`, including Worker typecheck, bundle validation, tests, and Prisma validation). No merge or deploy; wait for explicit approval.

## SALLAM — Bot API Free-plan CPU reduction (2027-01-01)

- Work is isolated on branch `fix/bot-api-free-cpu-reuse-prisma`, created from the current `main`.
- `handleBotRuntime()` now uses the existing isolate-local `createReusableDatabase(env)` cache and no longer disconnects that reusable Prisma client after each request. Runtime-enabled, DATABASE_URL, token authentication, and all four Bot API rate-limit checks remain intact.
- Bot API flow regression coverage asserts `getMe`, `getWebhookInfo`, and `getUpdates` use the reusable factory and do not call `$disconnect()`.
- Read-only Cloudflare Observability inspection (last 24 hours) confirmed `exceededCpu` on all three Bot API read routes. Recent failed samples: `getMe` 19 ms CPU; `getWebhookInfo` 10 ms; `getUpdates` 10–22 ms. Earlier successful calls also recorded 14–28 ms CPU, showing that the current Free-plan 10 ms ceiling is exceeded intermittently.
- The same inspection also confirmed `exceededCpu` for `POST /api/v1/polls/:pollId/vote` (9–10 ms on failed samples); a successful vote sample used 40 ms CPU and 10.6 s wall time. Per scope, `handleChat` and poll voting are deliberately unchanged; track this as a separate follow-up if it persists after the Bot API client-reuse change.
- `BotRuntimeService.authenticate()` performs one indexed bot lookup by token prefix, one SHA-256 digest, and constant-time comparison. No duplicate hashing or obvious safe CPU optimization was found; token validation/security is unchanged.
- No Wrangler config, DB schema, migrations, rate-limit bindings, E2EE, message delivery, Durable Objects, realtime store, or `handleChat` changes.
- The reusable-client change is expected to reduce repeated Prisma/adapter initialization on warm isolates; it cannot guarantee that cold-start Prisma initialization or the authentication query will fit within 10 ms. Recheck real `cpuTimeMs` after an owner-approved deployment.
- Validation status: GitHub CI pending. The requested local commands (`prisma:generate`, `typecheck`, `test`, and Wrangler dry-run) have not been run in this remote GitHub-editing session.
- PR #309 merged by squash after GitHub Actions passed (worker and control-center). Merge commit: `630c2140ca8438b288aa1c30c843f18c5ff5e0bc`. No Worker deployment.

## SALLAM — Bot API Prisma client reuse rollback (2027-01-01)

- Draft rollback branch `revert/bot-api-prisma-reuse-309` reverses only the `handleBotRuntime()` Prisma lifecycle and its corresponding regression test from PR #309 (`630c2140ca8438b288aa1c30c843f18c5ff5e0bc`).
- Bot API returns HTTP 500 on `getMe`, `getWebhookInfo`, and `getUpdates`; Worker logs previously showed PrismaPg connection timeouts. The `/ready` endpoint independently reports `database: connected` and `databaseEndpoint: prisma-pooled`. This does not prove the reusable Bot API pool is healthy; rollback is intended to isolate the lifecycle change.
- `handleBotRuntime()` returns to per-request `createDatabase(env)` and disconnects that client in `finally`. The four rate-limit bindings, token authentication, and Bot API routes are preserved.
- `database.ts`, Wrangler configuration, secrets, database schema/migrations, message delivery, Durable Objects, realtime, E2EE, and WebRTC are unchanged.
- Draft PR only. No merge or deployment authorized. Validate Worker tests, typecheck, and Wrangler dry-run in CI before considering merge.

## SALLAM — Bot knowledge Hybrid RAG (Stage 1, Draft)

- Work is isolated on branch `feat/bot-knowledge-hybrid-rag`, based on current `main`; Draft PR will remain unmerged until explicit owner approval.
- The existing lexical search is preserved as the fallback. Semantic retrieval uses the existing `env.AI` binding and stores packed Float32 vectors in a separate PostgreSQL `BotKnowledgeEmbedding` table; no Vectorize, Queues, new bindings, or paid Cloudflare resources are introduced.
- Model selected: `@cf/baai/bge-m3`, multilingual (Cloudflare describes it as multi-lingual); configured vector width: 1,024 dimensions. Model and dimensions are centralized in `bot-knowledge-embeddings.ts`.
- Workers AI Free includes 10,000 Neurons/day. On Workers Free, exceeding the daily allocation rejects further inference rather than billing overage; failed embedding calls are best-effort and lexical retrieval remains available. Workers Free request CPU ceiling is 10 ms; waiting on AI/database network calls is excluded from CPU time.
- Semantic search is bounded to 200 embeddings for the requested bot and READY documents, with a 0.35 cosine threshold and RRF fusion. At the full candidate cap, the similarity loop performs at most about 204,800 multiply-accumulate operations plus decoding up to 819,200 vector bytes; actual Worker CPU time is not yet measured and must be validated in CI/production telemetry before rollout.
- New embedding storage migration is additive and idempotent (`CREATE TABLE/INDEX IF NOT EXISTS`, guarded FK creation); no existing columns or data are altered. Uploads remain READY if embeddings are unavailable. Backfill is an explicit owner-scoped, per-bot bounded service method; no automatic production backfill.
- No changes to Wrangler bindings, rate limits, Bot API methods, polls, realtime delivery, E2EE, WebRTC, media, or Local-First sync.
- Validation and CI status are tracked in the PR. No production migration, merge, or deployment is authorized.
