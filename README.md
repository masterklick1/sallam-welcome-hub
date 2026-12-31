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

## SALLAM — текущий технический статус (2026-12-31)

### Bot API / Webhook Receiver — PR #293
- PR: https://github.com/masterklick1/sallam-welcome-hub/pull/293 (Draft, не слит).
- Ветка: `feat/sallam-webhook-test-receiver`.
- Head: `ed01f4b6b5ec4e3530526ebcbd232dea091579ea`.
- Добавлены изолированный Cloudflare Worker `tools/sallam-webhook-test/` и отдельная CI-проверка `.github/workflows/sallam-webhook-test.yml`.
- Проверка GitHub Actions `SALLAM webhook receiver checks`: SUCCESS; `wrangler deploy --dry-run` успешен. Это проверка сборки, не фактический deploy.
- Схема подписи сверена с `backend/worker/src/lib/bot-service.ts`: SHA-256(secret) в lowercase hex, затем HMAC-SHA256 тела запроса с UTF-8 hex digest как ключом; headers `x-sallam-signature`, `x-sallam-bot-id`, `x-sallam-update-id`.
- README в тестовом каталоге исправлен: `setWebhook` принимает поле `secret` (не `secret_token`).
- Изменения в PR ограничены четырьмя файлами: receiver, wrangler config, его README и отдельный CI workflow.

### Cloudflare / безопасность
- Cloudflare подключение доступно под основным аккаунтом.
- На аккаунте существует production Worker `sallam-api`; его не изменяли и не деплоили.
- Отдельного `sallam-webhook-test-receiver` пока нет.
- Production webhook не включался. Ранее `getWebhookInfo` показал 5 pending updates; очередь сохраняется. Приёмник ещё не имеет настроенного секрета и URL.
- Никаких изменений Prisma, БД, bot token или production webhook configuration не выполнялось.

### Следующий шаг
1. Завершить ревью PR #293 и получить явное решение на merge; до этого PR остаётся Draft.
2. После разрешения отдельно создать/deploy Worker `sallam-webhook-test-receiver`, настроить независимый webhook secret и проверить `/health`.
3. Перед любым `setWebhook` ещё раз проверить pending queue; сохранить все ожидающие updates, использовать `drop_pending_updates=false`.
4. Проверить фактическую доставку тестового update и подпись; затем вернуть Polling через `deleteWebhook` с сохранением очереди.
5. Production `sallam-api`, Prisma, схемы БД и прочие функции не трогать.
