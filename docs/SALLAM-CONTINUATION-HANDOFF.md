# SALLAM — Continuation Handoff

> Рабочий журнал для продолжения разработки в новом чате. Обновлять после каждого существенного шага: что проверено, что изменено, текущий статус, что осталось и точный следующий шаг. Не считать гипотезы подтверждёнными фактами.

**Дата обновления:** 2026-12-28 (PR #268 merged; handoff refreshed)  
**Основной репозиторий:** `masterklick1/sallam-welcome-hub`  
**Основная ветка:** `main`  
**Последний подтверждённый commit main:** `6ee8055ae0089989114758d62c634d387835b003` (PR #268)  
**Handoff PR:** [#266](https://github.com/masterklick1/sallam-welcome-hub/pull/266) (draft; журнал ведётся в этой ветке).
**Cloudflare account:** SALLAM production account (ID хранится в рабочем контексте; секреты в документацию не записывать).

## Правила работы — обязательно

- Все изменения — небольшими изолированными PR; не коммитить напрямую в `main`.
- Merge готовых небольших PR разрешён пользователем в рамках текущей работы; перед merge обязательны актуальные зелёные CI и проверка diff. Production deploy не выполнять без отдельного разрешения.
- Перед merge проверить актуальные head SHA, mergeability и все CI checks; не оставлять красные проверки.
- После разрешённого merge проверить Cloudflare deployment workflows до заявления об успешном деплое.
- DB migrations только additive/idempotent.
- Сохранять существующие рабочие функции. Не трогать E2EE, привязку устройств, синхронизацию сообщений, Signal/crypto keys, кэш расшифрованных сообщений/медиа, WebRTC calls и media flow без отдельного запроса и подтверждённого дефекта.
- Не просить пользователя запускать миграции или вручную деплоить Worker.
- Никогда не просить прислать и не выводить `DATABASE_URL`, ключи, токены или другие секреты.
- Lovable Publish клиентской части запускает пользователь; Cloudflare Worker деплоится GitHub Actions после merge.
- После каждого существенного шага обновлять этот handoff через отдельный PR, не прямой записью в `main`.

## Текущая задача: Control Center показывает API/БД как недоступные

### Что уже внедрено и подтверждено

Control Center: https://sallam-control-center.masterklick1.workers.dev

- PR #259: исправлена авторизация через Cloudflare Access JWT; owner email настроен.
- PR #260: readiness diagnostics.
- PR #261: безопасная диагностика upstream 404.
- PR #262: Service Binding `SALLAM_API` в `sallam-control-center` к `sallam-api`.
- PR #263: live observability UI.
- PR #264: отдельные проверки API `/health` и `/ready`.
- PR #265: подписанные агрегированные метрики для Control Center. CI и оба Cloudflare deploy workflow были успешны. Секрет `CONTROL_CENTER_METRICS_SECRET` настроен в обоих Workers; его значение нигде не хранить и не раскрывать.
- Пользователь подтвердил, что owner login работает, Control Center открывается и показывает статус платформы.

### Текущие симптомы из production

Последняя проверка Cloudflare Observability охватывала около 45 минут 2026-12-27:

- `sallam-api` выдавал `Error: timeout exceeded when trying to connect` при запросах к PostgreSQL через Prisma adapter.
- `sallam-control-center` получал HTTP 502 на `/api/metrics`; длительность около 10.9–11.3 секунд.
- Ранее `/health` отвечал HTTP 200; это проверяет жизнь Worker, но не соединение с БД.
- `/ready` выполнял DB check и отменялся примерно через 5 секунд.
- Cron events Worker продолжали исполняться, что не доказывает постоянную доступность БД для HTTP-пути. Нужна дополнительная проверка; нельзя объявлять БД полностью недоступной или считать причину окончательно установленной.

### Код, который уже осмотрен на main

- `backend/worker/src/lib/database.ts`:
  - `createDatabase()` создаёт новый `PrismaPg` adapter / `PrismaClient`.
  - Pool: `max: 1`, `connectionTimeoutMillis: 10_000`, `idleTimeoutMillis: 60_000`.
  - `createDatabaseCache()` и `createReusableDatabase()` существуют для повторного использования клиента, но обычные HTTP handlers продолжают вызывать `createDatabase()`.
- `backend/worker/src/index.ts`:
  - `/internal/control-center/metrics` создаёт отдельный Prisma client, вызывает `readControlCenterMetrics()`, затем disconnect.
  - `/ready` также создаёт отдельный Prisma client, делает `SELECT 1`, затем disconnect.
  - Cron-пути создают собственный client и disconnect в finally.
- `backend/worker/src/lib/control-center-metrics.ts`:
  - Выполняет 14 параллельных Prisma count-запросов (users/devices/conversations/messages/bots/calls).
  - Возвращает только агрегированные числа; не читает текст сообщений, идентификаторы или E2EE данные.
- `backend/worker/wrangler.jsonc`: Worker `sallam-api`, cron `* * * * *` и `*/15 * * * *`, DO binding `SALLAM_REALTIME`, R2 binding `SALLAM_MEDIA`.

### Дополнительная проверка Prisma Postgres (read-only, 2026-12-27)

Через подключённый Prisma workspace выполнена проверка метаданных и безопасный SQL SELECT:

- Найден единственный проект Prisma: `idealistic-salmon-camel`; production branch `main`.
- База `Development` — default database проекта, статус Prisma API: `ready`, регион **Asia Pacific (Singapore)**.
- Прямой read-only SQL-запрос к этой базе успешно выполнился: PostgreSQL **17.2**, ответ получен 2026-12-27 17:40:43 UTC.
- В момент проверки: **11/50** соединений, 1 активное, 10 без указанного application_name; ожидающих соединений — 0. Это не похоже на исчерпание лимита соединений в момент проверки.
- В Prisma workspace перечислены connection-string labels, в том числе `sallam-worker-runtime` и `sallam-cloudflare-worker`; значения строк не читались и не раскрывались. По одним именам нельзя определить, какой endpoint сейчас находится в Cloudflare secret `DATABASE_URL` и является ли он pooled/direct.
- В Prisma project нет Compute apps и нет resolved Compute variables; это проект управляемой Prisma Postgres DB, а не Prisma Compute runtime.\n- Cloudflare Worker settings подтверждают binding `DATABASE_URL` типа `secret_text`; значение безопасно не читается. Worker использует `nodejs_compat`; Hyperdrive binding отсутствует.\n- Актуальная документация Prisma для Cloudflare Workers рекомендует для `@prisma/adapter-pg` именно pooled connection string (`pooled.db.prisma.io`) для runtime; direct (`db.prisma.io`) предназначен для миграций/admin. Prisma также предупреждает о малом лимите direct connections при параллельных Worker invocation. См. [Prisma Cloudflare Workers guide](https://www.prisma.io/docs/guides/deployment/cloudflare-workers) и [Prisma connection pooling](https://www.prisma.io/docs/postgres/database/connection-pooling).\n- Пока неизвестно, какой именно hostname зашит в Cloudflare secret `DATABASE_URL`; это сейчас главный непроверенный пункт. Не извлекать и не логировать полный URL.
- Автоматические backups в ответе Prisma не перечислены. Никаких изменений базы/данных/настроек не выполнялось.

**Вывод:** база существует, Prisma помечает её как ready, и SQL доступен через Prisma control plane. Это исключает версию «база полностью выключена», но **не доказывает**, что Cloudflare Worker использует правильный endpoint/credential или что его сетевой путь стабилен.

### Диагноз и гипотезы

**Подтверждено:** запросы Control Center падают на этапе установления соединения PostgreSQL через Prisma adapter с сообщением `timeout exceeded when trying to connect`.

**Не подтверждено:** что Worker использует direct endpoint вместо pooled. Это сильная проверяемая гипотеза с учётом Prisma guidance, но пока не доказана. Также не подтверждено, что причиной являются 14 параллельных count-запросов или сетевой сбой.

### Диагностический PR #267 — merged и deployed

- PR #267 merged squash в `main`: commit `334080d2e3f1cb828157ab8ad1ed0670715f3b33`.
- PR CI run `52146848481` — success, оба job зелёные.
- Production deploy workflow `52152549759` (Deploy SALLAM Worker) — **success**. Все 10 шагов прошли, включая Prisma generate, typecheck, tests, Prisma validate, Apply database changes и Deploy only SALLAM Worker.
- Cloudflare Observability после деплоя показала запросы к `/health` со статусом 200 и `/ready` со статусом 200. `/ready` занимал около 3.3–5.0 секунд. Доступен факт HTTP 200, но тело ответа с `databaseEndpoint` ещё не было извлечено, поэтому фактический endpoint class пока неизвестен.
- После деплоя `/internal/control-center/metrics` всё ещё завершился HTTP 500 примерно за 10.6 секунд с `timeout exceeded when trying to connect` в `PrismaPgAdapter`. Следовательно, deployment успешен, но DB connectivity issue не решена.

### Диагностический PR #267 — детали

- [PR #267](https://github.com/masterklick1/sallam-welcome-hub/pull/267) — merged, branch `diagnostics/prisma-db-endpoint-classification`.
- Добавлен безопасный классификатор endpoint: `prisma-pooled`, `prisma-direct`, `other`, `missing`, `invalid`.
- `/ready` отдаёт только класс endpoint; полный URL, hostname, логин, пароль и query параметры не раскрываются.
- Добавлены unit tests для всех классов.
- Изменены только `database.ts`, `database.test.ts`, `index.ts`; никаких секретов, DB или рабочих подсистем не меняли.
- CI run `52146848481` завершился `success`: `worker` и `control-center` jobs зелёные; Prisma generate, typecheck, tests, Prisma validate и migration SQL generation — success. PR #267 успешно слит после разрешения пользователя; production deploy `52152549759` также `success`.

### Следующие шаги

1. Продолжить read-only диагностику: собрать свежие логи `sallam-api` и `sallam-control-center`, сопоставить request timestamps, path, wall time и ошибки.
2. Получить JSON body production `/ready` и прочитать только `databaseEndpoint` (должно быть одно из `prisma-pooled`, `prisma-direct`, `other`, `missing`, `invalid`). Не пытаться читать или логировать `DATABASE_URL`. Cloudflare telemetry подтверждает HTTP 200, но не показывает response body; внешний web fetch к workers.dev endpoint недоступен используемому web reader.
3. После получения класса сопоставить его с Prisma recommendation. Если `prisma-direct`, предложить замену Worker secret на pooled endpoint, но не менять secret без явного разрешения.
4. Сравнить HTTP DB lifecycle с cron и Durable Object lifecycle. Проверить, не закрывается ли/не создаётся ли слишком много пулов и нет ли concurrency/connection pressure.
5. Не делать массовый рефакторинг database layer. Если причина подтверждена — предложить минимальный изолированный PR с тестами, сохранив прежний lifecycle всех критичных подсистем.
6. После изменения проверить Worker CI и тесты. Не merge без явного разрешения пользователя; после разрешённого merge проверить Cloudflare deploy.
7. Повторно проверить Control Center после устранения причины: `/health`, `/ready`, `/api/metrics` и реальные агрегированные значения.

## Другие открытые задачи / PR

- PR #255 — закрыт как superseded: его подтверждённые UX-пункты реализованы в PR #268; повторно их не внедрять.
- Уточнять актуальный статус PR/CI через GitHub непосредственно перед действиями: этот файл не заменяет live-проверку.

## Последний рабочий шаг (2026-12-27)

- PR #267 merged; production Worker deploy workflow `52152549759` подтвердился как `success`.
- Production telemetry после деплоя: `/health` HTTP 200; `/ready` HTTP 200 (wall time около 3.3–5.0 сек); `/internal/control-center/metrics` HTTP 500, около 10.6 сек, `timeout exceeded when trying to connect` в Prisma adapter.
- `/ready` HTTP 200 подтверждает выполнение маршрута, но без response body нельзя считать установленным endpoint class. Текущий класс `databaseEndpoint` пока не прочитан.
- Runtime код после #267 не менялся; никаких секретов вручную не читали. Workflow выполнил штатный шаг `Apply database changes`, хотя PR не содержал новых миграций.
- Следующий шаг: получить только JSON-поле `databaseEndpoint` из `/ready` безопасным способом, затем продолжить диагностику Prisma timeout. Не менять secret или database lifecycle без подтверждённой причины и разрешения пользователя.

## Как продолжать в новом чате

Сначала прочитать этот файл целиком и проверить текущий `main`, открытые PR и CI в GitHub. Продолжить с раздела «Следующие шаги» текущей задачи. Не просить пользователя повторять уже зафиксированный контекст. После каждого существенного действия обновить этот файл в отдельном PR.


## Дополнительная read-only проверка (2026-12-27, после продолжения)

- Повторно прочитан актуальный handoff в draft PR #266; PR остаётся открытым/draft и не сливался.
- Из main повторно прочитаны backend/worker/src/index.ts, backend/worker/src/lib/database.ts и backend/worker/src/lib/control-center-metrics.ts.
- Подтверждена форма ответа GET /ready: при успешной проверке поле находится по пути data.databaseEndpoint; маршрут отдаёт только классификацию prisma-pooled | prisma-direct | other | missing | invalid, не полный URL.
- /ready создаёт Prisma client, выполняет SELECT 1 и disconnect; metrics route создаёт отдельный client и запускает 14 count-запросов через Promise.all. Это наблюдение кода, но не доказательство причины timeout.
- Cloudflare API вернул список Worker Tails для sallam-api: активный tail существует, но его URL — WebSocket stream, который доступными средствами этой сессии прочитать нельзя. Cloudflare API connector не выполняет произвольные внешние HTTP-запросы, поэтому получить response body /ready через него нельзя.
- Фактическое значение data.databaseEndpoint пока не установлено. Нельзя делать вывод prisma-direct или prisma-pooled только по наличию HTTP 200.
- Runtime, секреты, база, миграции и рабочие подсистемы не изменялись. E2EE, linked devices, message sync, media и calls не затрагивались.
- Следующий необходимый факт: пользователь открывает https://sallam-api.masterklick1.workers.dev/ready и передаёт только значение data.databaseEndpoint (одно из пяти допустимых значений), не копируя весь JSON, URL или секреты. После этого продолжить соответствующую ветку диагностики.


## Подтверждение типа production endpoint (2026-12-27)

- Пользователь открыл production GET https://sallam-api.masterklick1.workers.dev/ready и передал JSON. Получено data.databaseEndpoint = prisma-direct, database = connected, status = ok. Это достоверно подтверждает: текущий Worker DATABASE_URL классифицируется как direct endpoint (hostname-класс db.prisma.io); сам URL и credentials не раскрывались.
- Актуальная документация Prisma (проверена 2026-12-27): Cloudflare Workers guide требует для Prisma Postgres Worker runtime pooled connection string с pooled.db.prisma.io; direct db.prisma.io предназначен для Prisma CLI/migrations/admin. Prisma connection pooling docs объясняют, что direct работает при низкой нагрузке, но под production concurrency может исчерпать лимит соединений. Источники: https://www.prisma.io/docs/guides/deployment/cloudflare-workers и https://www.prisma.io/docs/postgres/database/connection-pooling.
- Поэтому несоответствие конфигурации подтверждено, а использование direct endpoint является сильной причиной production timeout. Это ещё не доказывает, что оно единственная причина всех ошибок.
- Read-only Prisma inventory вернул только названия connection-string records: Prisma Postgres API Key, console-connection-string (несколько), sallam-worker-runtime, sallam-cloudflare-worker. По именам нельзя определить pooled/direct и нельзя безопасно выбирать запись для Worker secret. Значения connection strings не запрашивались.
- Рекомендованное исправление: переключить Cloudflare Worker secret DATABASE_URL на pooled connection string той же production database/credential; сохранить direct URL отдельно для миграций/admin. Перед заменой нужно точно выбрать существующую pooled строку в Prisma Console или создать отдельную named connection string, не удаляя старую.
- Изменение Cloudflare secret — production configuration write и может повлиять на доступность. Без отдельного явного разрешения пользователя не выполнять. После разрешения — заменить только secret DATABASE_URL для sallam-api, не трогать control-center secret, код, DB, миграции и другие подсистемы; затем проверить /ready и Control Center metrics, а также Cloudflare deployment/runtime logs.
- На этом шаге никаких секретов, Cloudflare settings, Worker code, базы или миграций не меняли. E2EE, привязка устройств, синхронизация, media и calls не затрагивались.


## Production DB timeout — resolved (2026-12-28)

This section supersedes the earlier open diagnosis above.

- User explicitly approved changing only the Cloudflare Worker secret `DATABASE_URL` on `sallam-api`.
- The runtime endpoint was changed from Prisma Postgres Direct to Pooled. Production readiness returned:
  - `status: ok`
  - `database: connected`
  - `databaseEndpoint: prisma-pooled`
  - `environment: production`
- The user then rotated/replaced the credential in Cloudflare and rechecked production readiness. The new credential also returned `database: connected` and `databaseEndpoint: prisma-pooled` (latest user-provided check at 2026-12-27T19:39:55.497Z).
- Control Center owner session was confirmed. The dashboard now displays real aggregate counters:
  - users 4; active users 4; bot accounts 2
  - devices 12; active in 24h 3
  - conversations 15 (13 direct, 2 groups)
  - messages 287 (count only)
  - bots 2 (2 active)
  - calls 37; successful 28; errors 0
  - API and database both shown available; Control Center HTTP 200.
- Directly opening the internal metrics endpoint without owner auth returned `OWNER_ACCESS_REQUIRED`; this is expected access control, not a database failure. The owner-authenticated Control Center successfully loaded the metrics.
- No code, schema, migrations, data, E2EE, linked-device, message-sync, media, or WebRTC changes were made for this fix. Only the Worker runtime connection secret was changed by the user.
- Do not record, request, or expose any connection string, password, token, or secret. User reports the credential has been replaced; no secret value was read by the assistant.
- Production issue is considered resolved based on the user's live readiness JSON and Control Center dashboard output. No need to repeat device/E2EE tests or touch those systems.

## Current next work

- Keep PR #266 as the living handoff document; this PR remains documentation-only.
- PR #255 was closed on 2026-12-28 as superseded by PR #268. Its original findings were compared against the #268 diff: token regeneration/revocation confirmations, webhook removal confirmation, webhook-vs-polling guidance, and synthetic test-result clarity are implemented in #268. The remaining responsive/accessibility acceptance item is not yet verified and must be tested separately; do not duplicate the implemented changes.
- PR #268 merged into main at `6ee8055ae0089989114758d62c634d387835b003`; changed only `BotsScreen.tsx` and `i18n-app.ts`. Pre-merge Frontend CI and reported typecheck/E2EE media tests/production build were successful. Post-merge push workflow/deployment status was not confirmed at the time of this handoff update; do not claim production deployment.
- Roadmap: continue the bot-platform audit from current main and open PRs, verify only genuinely missing capabilities, then prioritize Mini Apps as the next feature area after the bot-management audit. Do not reimplement existing Bot API, command editor, update queue, or #268 UX improvements.
- Preserve all standing constraints: small isolated PRs, CI green before merge, no production deploy without separate approval, additive/idempotent migrations only, and do not touch E2EE, linked devices, message sync, crypto keys/cache, media, or WebRTC absent a separately reported defect.


## Handoff refresh — 2026-12-28

- Reconciled this document against the latest known main commit after PR #268: `6ee8055ae0089989114758d62c634d387835b003`.
- PR #268 is merged. It implements the previously identified bot-management UX safety improvements: confirmations for token regeneration/revocation and webhook removal; nontechnical Webhook/Polling guidance; clearer synthetic test-update feedback; five-locale copy.
- PR #255 audit was compared line-by-line with #268. All four functional UX gaps and synthetic-test clarity from that audit are covered by #268. The remaining item is responsive/mobile and accessibility acceptance testing across supported locales; this is a verification task, not a reason to repeat the code changes.
- PR #255 is being closed as superseded by #268; its audit document remains useful as historical evidence but is no longer an active implementation PR.
- PR #268 pre-merge checks were green as recorded in the working context. Its post-merge push CI and production deployment are not yet confirmed here. Do not infer deployment from merge.
- This refresh changes documentation only. No runtime code, database, migrations, secrets, production configuration, user data, E2EE, linked devices, media, or calls are changed.
