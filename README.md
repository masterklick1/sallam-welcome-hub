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
