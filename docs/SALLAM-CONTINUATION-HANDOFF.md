# SALLAM — Continuation Handoff

> Рабочий журнал для продолжения разработки в новом чате. Обновлять после каждого существенного шага: что проверено, что изменено, текущий статус, что осталось и точный следующий шаг. Не считать гипотезы подтверждёнными фактами.

**Дата обновления:** 2026-12-30 (PR #284 merged; edited_message integrated; next step is focused HTTP-flow coverage)  
**Основной репозиторий:** `masterklick1/sallam-welcome-hub`  
**Основная ветка:** `main`  
**Последний подтверждённый commit main:** `6e51677e8c7dc2d01129b4d5bac6ebdd31deadea` (PR #284)  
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


## Актуальное состояние — 2026-12-28, после PR #274 и #275

Этот раздел новее предыдущей дорожной карты выше и имеет приоритет при продолжении работы.

### Подтверждённые изменения main

- PR #274 merged: `d28e0e04408dd2c576a30e5807652c9a91cec6b3`. Исправлен контекст AI-ботов в группах: бот получает последние plaintext-сообщения участников после собственного вступления в группу; E2EE исключён.
- Post-merge Worker deployment для PR #274, run `52235147457`, attempt 2 — success. Причина первой неудачи была PostgreSQL advisory-lock timeout P1002; повторный запуск завершился успешно.
- PR #275 merged: `22d64b4487655510cd7b364ac6cf8e68abd1f6b4`. Добавлен service-level полный тест QR pairing flow. Изменение тестовое, production runtime logic не менялась.
- PR #275 CI run `52237860407` — success: jobs `worker` и `control-center` прошли; worker typecheck, tests, Prisma validate и migration SQL generation завершились успешно.
- Post-merge Worker deployment для PR #275: run `52237995354` — success. Шаг `Apply database changes` завершился success, `No pending migrations to apply`, `New tables: none`; Worker `sallam-api` deployed, Cloudflare Version ID `a922f4f3-08e9-4426-aeaf-c7cdf8d19e89`.

### Привязка устройств — аудит актуального main

**Важное уточнение:** старый handoff/вложенный файл ошибочно перечислял QR-экран и список устройств как ещё не реализованные. В актуальном `main` они уже присутствуют. Не создавать их повторно.

Подтверждено чтением исходников:
- `backend/worker/src/lib/linked-device-service.ts`: создание короткоживущего QR challenge (TTL 2 минуты), хранение SHA-256 hash секрета, подтверждение challenge авторизованным пользователем, однократное получение сессии вторым устройством, список устройств и отзыв устройства/сессий.
- `backend/worker/src/index.ts`: маршруты `POST /api/v1/devices/link/request`, `POST /api/v1/devices/link/approve`, `POST /api/v1/devices/link/claim`, `GET /api/v1/devices`, `DELETE /api/v1/devices/:id`, `POST /api/v1/devices/revoke-others`. Approve и device-management требуют access-token; request/claim — публичные этапы QR handshake.
- `sallam/src/components/auth/DeviceLinkPanel.tsx`: QR generation, approval flow, camera scan и manual paste fallback; login mode polls claim endpoint, saves returned session and reloads.
- `sallam/src/components/auth/LoginScreen.tsx`: QR login entry point.
- `sallam/src/components/SettingsScreen.tsx`: device list, refresh, revoke single device and end other sessions.
- `sallam/src/lib/sallam-api.ts`: client API functions для QR pairing и device management.
- `backend/worker/src/lib/linked-device-service.test.ts`: unit tests для challenge, approval, single-use claim и revoke semantics. PR #275 добавил отдельный end-to-end service-state test, который проходит полный цикл create → approve → claim → повторный claim rejected.

### Состояние базы / миграции — подтверждено deployment logs

Во время успешного deployment PR #274 (run `52235147457`) workflow подключился к production Prisma Postgres:
- найдено 22 миграции;
- Prisma сообщил `No pending migrations to apply`;
- в диагностическом snapshot таблицы `DeviceLinkChallenge` было 4 записи, `Device` — 12 записей, `DeviceKeyBundle` — 3 записи, `DeviceOneTimePreKey` — 600 записей.
Это подтверждает, что migration `20261215000300_linked_devices_foundation` уже применена к текущей базе; повторно запускать/создавать её не нужно. Схему и данные вручную не меняли.

### Что ещё НЕ подтверждено

- Нет подтверждённого реального пользовательского E2E-теста на двух физических устройствах/двух независимых браузерах с фактической авторизацией.
- Unit/service-state test PR #275 проверяет последовательность и атомарность сервиса через fake Prisma adapter; он не доказывает, что камера, QR UI, production auth/session persistence и мобильная оболочка работают вместе на реальных устройствах.
- Синхронизацию обычных сообщений между несколькими активными устройствами нужно проверять отдельно после подтверждения реальной привязки. Не менять E2EE/Signal/key bundles/cache в рамках такого теста.

### Точный следующий шаг

1. Проверить финальный статус deployment run `52237995354` и подтвердить текущий main SHA.
2. Выполнить реальный smoke test QR pairing: открыть SALLAM на новом браузере/устройстве, создать QR, на уже авторизованном устройстве открыть Settings → Devices, отсканировать QR (или использовать manual paste), подтвердить имя устройства; убедиться, что новое устройство входит в тот же аккаунт с отдельной сессией и отображается в списке устройств.
3. Проверить отрицательные сценарии: истёкший QR и повторное использование уже consumed QR не должны выдавать сессию; чужой пользователь не должен получить доступ без подтверждения на авторизованном аккаунте.
4. Проверить отзыв только тестового второго устройства и убедиться, что его сессия перестаёт работать, а основное устройство остаётся авторизованным.
5. После этого — отдельный read-only тест синхронизации сообщений между двумя сессиями. Не менять E2EE, криптоключи, media, calls или realtime architecture без обнаруженного дефекта.
6. Android PR #206 остаётся отдельным draft; Codemagic APK/AAB и native camera flow ещё не подтверждены. Не объявлять Android/iOS multi-device production-ready до реального build/device test.

Все изменения PR #275 были тестовыми. Не требуется повторно создавать миграцию, QR UI, routes, device list или revoke flow.


## Актуальное состояние — 2026-12-28, PR #276 и read-only аудит Bot API queue

### PR #276 — AI history + knowledge context

- PR #276 merged squash в `main`: commit `809307436b632cbd6be89633f785752764d67db6`.
- CI run `52240084943`: success; jobs `worker` и `control-center` зелёные.
- Post-merge Worker deployment run `52240715450`: success. Подтверждены шаги typecheck, tests, Prisma validate, Apply database changes и Deploy only SALLAM Worker.
- Реализация подключает существующие `loadBotConversationHistory` и `searchBotKnowledge` к production AI reply handler. Миграций не добавлялось.
- E2EE, отправка сообщений/idempotency, realtime, linked devices и WebRTC не менялись.

### BotUpdate queue — только read-only inspection

Через Prisma workspace подтверждены production project `idealistic-salmon-camel`, production branch `main`, default database `Development` со статусом `ready`. Выполнен агрегированный SQL SELECT по очереди; содержимое payload не выбиралось.

Снимок на момент запроса:
- Bot: `admin_bot`.
- Pending rows: **21**.
- Webhook выключен; режим — polling.
- Старейшая запись: `2026-12-26T07:36:30.656Z`; самая новая: `2026-12-27T12:35:55.437Z`.
- Для всех 21 строк: `deliveryAttempts = 0`, нет `lastDeliveryError`, действующих lease и запланированных retry.
- Среди типов присутствуют `message` и `test`. Точное распределение по типам и отдельные update IDs не получены: последующие read-only detail SELECT вернули `Resource not found`. Не пытаться восстанавливать их догадками.

### Подтверждённая семантика кода

- `BotService.createUpdate` создаёт типы `message` и `test`.
- `POST /api/v1/bots/:id/updates/test` создаёт синтетическое событие типа `test`; кнопка тестирования в `BotsScreen.tsx` вызывает именно этот маршрут. UI явно помечает результат как synthetic test.
- `POST /api/v1/bots/:id/updates/incoming` и production message dispatcher создают `message`.
- `BotRuntimeService.getUpdates` допускает `allowed_updates` только для `message`, `callback_query`, `inline_query`. Без фильтра метод возвращает события всех типов. При положительном offset метод сначала удаляет записи с `updateId < offset`; это acknowledgement/destructive operation.
- Поэтому синтетические `test` события попадают в ту же таблицу и счётчик pending, что и реальные updates. При фильтре `allowed_updates` они могут быть скрыты из ответа; последующее продвижение offset может удалить более старые записи. Это подтверждённая семантика кода, но не доказательство точной причины текущего backlog.
- Webhook dispatcher не запускался для этих записей: у бота webhook выключен, у всех строк ноль delivery attempts.

### Ограничения и безопасность проверки

- Не вызывались `getUpdates` с offset, `deleteWebhook` с `drop_pending_updates`, `setWebhook` с удалением очереди и любые операции acknowledgement/delete.
- Никакие BotUpdate, Bot, пользовательские данные, secrets, настройки и миграции не менялись.
- Payloads и тексты сообщений не читались.
- Число 21 — снимок на время SQL SELECT, не обещание текущего live count.

### Следующий точный шаг

1. Отдельно проверить, какие API rate limits уже существуют для Bot API routes и какие группы маршрутов обходят их; не менять код до завершения проверки.
2. Подготовить один изолированный PR для общего Bot API rate limiting только после чтения всех route entry points, auth flow и текущих тестов.
3. Для queue оставить существующие записи нетронутыми. Не чистить synthetic `test` rows автоматически и не продвигать polling offset ради диагностики. Сначала определить ожидаемую семантику тестовых событий и совместимость с polling clients.
4. Не повторять аудит QR/linked devices и не трогать E2EE, crypto keys/cache, message sync, media или WebRTC.


## Rate limiting audit and PR #277 — 2026-12-28

### Existing coverage confirmed by source inspection

- No shared rate-limit middleware is present in `backend/worker/src/index.ts`; the bot-token handler authenticates a token and then dispatches Bot API methods without a common quota check.
- Existing bot-specific protection is limited to inline queries: `createBotInlineQuery` allows 20 queries per requester per bot per minute. This is a human-session route, not a general token-authenticated Bot API guard.
- Registration verification attempt exhaustion and password-reset verification lockouts return 429. `ApiError` already supports `RATE_LIMITED` and `Retry-After`.
- The Cloudflare account's seven existing Worker scripts were inspected read-only; none currently has a Rate Limiting binding.

### PR #277 — open draft

- PR: https://github.com/masterklick1/sallam-welcome-hub/pull/277
- Branch: `security/bot-api-rate-limits`
- Current head after documentation precision fix: `b98b7bccc67a130d6d182b8f3061d2d959e85f0d`.
- Adds three Cloudflare Workers Rate Limiting bindings, keyed by authenticated bot ID:
  - General Bot API: 600 requests / 60 seconds / bot / Cloudflare location.
  - POST methods: 120 requests / 60 seconds / bot / Cloudflare location.
  - Media uploads: 20 requests / 60 seconds / bot / Cloudflare location.
- 429 responses include `Retry-After: 60`; missing/unavailable bindings fail closed with 503.
- Existing inline-query limit remains unchanged. No DB migrations.
- Source/docs/tests changed only in `index.ts`, `wrangler.jsonc`, `bot-api-rate-limit.ts`, its test, and `BOT_RUNTIME_IDENTITY.md`.
- Cloudflare Rate Limiting is approximate and per location; it is not a strict global quota. A strict cross-location limit would require a separate coordination service; this PR deliberately does not touch the existing realtime Durable Object.
- CI run `52246723284` on the earlier code head completed successfully for Worker and Control Center. After the documentation update, current head CI run `52246886218` is still running/queued; do not use the earlier run as final validation.
- Prisma Cloud deploy check for the preview branch is still in progress. No production deployment has been performed.

### Exact next step

1. Wait for all checks on PR #277's current head to finish, including the Prisma Cloud deploy check.
2. If any check fails, inspect logs and fix narrowly; rerun CI.
3. Only after all required checks are green, mark PR #277 ready, review final diff, and merge under the user's standing instruction.
4. Verify the post-merge Worker deployment and confirm the three Rate Limiting bindings are present in the deployed `sallam-api` settings. Do not call the feature published before this confirmation.
5. Leave the 21 pending BotUpdate rows untouched; no polling offset, webhook toggle, acknowledgement, or delete operation for queue diagnosis.


### PR #277 — CI correction

- First final-head CI run `52247020656` failed only at the added Wrangler dry run: the Worker CI job used Node `22.18.0`, while npm resolved Wrangler `4.176.2`, which requires Node `>=22.19.0`. Typecheck had passed before that step.
- Corrected the Worker CI setup-node version to `22.19.0`, matching the already-working Control Center and production deploy workflows.
- New current PR head: `60486232138f8b2a3e39dcff914dd303a0a5ad82`.
- New CI run: `52247137692` — still in progress at last check; Control Center completed successfully, Worker job was in setup.
- Prisma preview build for this same commit: `bld_ubl2e28lrcwqndoc18cumztb`, state `running`. Previous preview builds were automatically cancelled when newer commits arrived; no production deploy.


### PR #277 — GitHub Actions green

- Final current-head workflow run `52247137692`: **success**.
- Worker job: install, Prisma generate, typecheck, `wrangler deploy --dry-run --config wrangler.jsonc`, unit tests, Prisma validate, initial schema SQL generation, artifact upload — all successful.
- Control Center job: authorization tests and bundle/static asset validation — successful.
- The Wrangler dry run confirms the new `ratelimits` configuration is accepted by the resolved Wrangler version.
- Prisma preview build `bld_ubl2e28lrcwqndoc18cumztb` was still `running` at the last read-only status check; the PR remains draft until that check resolves.


### PR #277 — merged and production deployment confirmed

- PR #277 merged squash into `main`: commit `4d90409d2432d50cad959ae4575e4997c0b7e6e6`.
- Post-merge Worker deployment run `52247372027`: **success**. Worker tests, typecheck, Prisma validation, database-change step, and Worker deploy all succeeded.
- Cloudflare production Worker: `sallam-api`.
- Confirmed latest Cloudflare deployment:
  - Deployment ID: `1cb83204-dabd-4341-9dee-285a00343597`.
  - Worker Version ID: `f17387c6-4463-4539-980f-4eaebc2eb6c4`.
  - Created: `2026-12-28T07:24:49.592719Z`.
  - Traffic: 100% to this version.
- Read-only Cloudflare Worker settings confirm all three production Rate Limiting bindings:
  - `BOT_API_RATE_LIMITER`: namespace `9826122801`, 600 / 60s.
  - `BOT_API_WRITE_RATE_LIMITER`: namespace `9826122802`, 120 / 60s.
  - `BOT_API_MEDIA_RATE_LIMITER`: namespace `9826122803`, 20 / 60s.
- No Prisma schema changes or DB migrations were added. No E2EE, realtime, calls, media storage, linked-device, or message pipeline changes.
- PR link: https://github.com/masterklick1/sallam-welcome-hub/pull/277
- Deployment link: https://github.com/masterklick1/sallam-welcome-hub/actions/runs/52247372027

### Next task after rate limiting

Begin a source-level audit of Bot API polling behavior and client usage:
1. Inspect `getUpdates` implementation, offset acknowledgement semantics, timeout handling, `allowed_updates`, and pagination.
2. Inspect all SALLAM bot clients that call `getUpdates`; determine whether they poll continuously, back off on empty responses/429, and advance offsets correctly.
3. Decide whether long polling is missing or only partially implemented; do not duplicate existing behavior.
4. Add focused tests before any behavior change. Keep the existing pending queue untouched; do not use positive offsets, acknowledgements, webhook changes, or deletes as a diagnostic.


### PR #278 — Bot API long polling merged and deployed

- PR #278 merged squash into `main`: commit `7ab882ba27e3a3b14379db1d4c97d512f677b92d`.
- CI run `52248139271`: Worker + Control Center success.
- Frontend CI run `52248139282`: success, including E2EE media tests and production build.
- Prisma preview check: success.
- Post-merge Worker deployment run `52248668364`: **success**.
- Cloudflare production Worker `sallam-api` now serves version `6d41da72-a622-4e06-9d35-42d72b99201b`, deployment ID `84f01468-9e5b-4ecc-8302-6aa1636e4f2a`, with 100% traffic.
- Read-only Cloudflare settings confirm four production Rate Limiting bindings:
  - General Bot API: 600 / 60s per bot per location.
  - POST methods: 120 / 60s per bot per location.
  - `getUpdates`: 120 / 60s per bot per location.
  - Media uploads: 20 / 60s per bot per location.
- Long polling is now available with `timeout=0..25` seconds; default `0` preserves immediate-response behavior. Polling checks immediately, then every 250ms→1s, returns when updates arrive or timeout expires, and stops waiting on request abort.
- Offset acknowledgement remains unchanged and is applied once before waiting. Webhook and polling remain mutually exclusive. No DB migrations.
- Public OpenAPI and Node/Python examples updated; Python client timeout is 35 seconds for a 25-second server wait.
- Runtime long polling has passed service tests and production deployment, but has not yet been exercised with a live external bot token. Do not claim live-client verification.

### Next task: Bot API end-to-end coverage

1. Inspect existing Bot API service and route tests; identify missing end-to-end coverage without duplicating service-level tests.
2. Add isolated integration tests for token authentication → incoming message/update creation → `getUpdates` retrieval/offset acknowledgement → `sendMessage` response, including long-poll wake-up and webhook conflict.
3. Use test database/fixtures only. Never use the production `admin_bot` queue for test acknowledgements or deletes.
4. Keep synthetic `test` events in the production queue untouched until their intended public semantics are decided; the 21-row snapshot included both `message` and `test` types.
5. After E2E coverage, audit public update type parity and separate synthetic test-event semantics from real update delivery if needed.


### PR work in progress — four Bot UX/runtime follow-ups (2026-12-30)

- Working branch: `feat/bot-inline-commands-i18n`, created from verified `main` head `6bef177fdfc3fbae78a288cc3358432d3f5c0aa0`. The earlier `edit/ast-YOVCF7I7` ref was not present; the three commits `cb89306`, `d01c93f`, and `6bef177` are already included in current `main`.
- Inline-query receipt now carries an internal owner-only webhook dispatch signal; `handleBots` strips it from the HTTP response and schedules `deliverWebhook` under the bot owner's identity with `ctx.waitUntil`. Polling behavior and public receipt fields are unchanged.
- Added independent best-effort cleanup for expired `BotCallbackQuery` and `BotInlineQuery` records in the 15-minute cron. Each table has its own catch; logs are emitted only for non-zero deletions. No migration.
- Added authenticated `GET /api/v1/bots/{botId}/public-commands`, backed by `listPublicCommands` for active bots. Existing owner-only command routes remain unchanged.
- Added SALLAM public-command fetch API and slash-command composer menu for direct bot chats, with in-memory per-bot cache, substring filtering, mouse selection, ArrowUp/ArrowDown/Escape/Tab controls, and no automatic send. Existing inline `@bot` handling remains separate.
- Added RU/EN/UZ/KK/TG translations for the bot directory and slash-command menu; the directory screen now uses `useT()`.
- Added focused unit tests for inline webhook signals, public command access, receipt cleanup, and command filtering/ordinary-send behavior.
- Updated `docs/backend/BOT_RUNTIME_IDENTITY.md`.
- CI on PR #281 head `25e8a2d`: Worker typecheck, Wrangler dry-run validation, Worker tests, Prisma validation, SALLAM TypeScript check, SALLAM unit tests, and SALLAM production build all passed. Root `bun run test --maxWorkers=2` and the dedicated root `tsconfig.sallam.json` command were not separately run by the current workflows. No merge or deploy; await explicit user approval.
- Protected files remain out of scope: `scripts/sallam-adapter.ts`, `realtime-store.ts`, `MediaService`, `isHumanCallPair`, `wrangler.jsonc`, `chatStore.ts`, E2EE paths, and the legacy Tinode safety checks.


## Актуальное состояние — 2026-12-30, после PR #284

### PR #284 — merged

- PR: https://github.com/masterklick1/sallam-welcome-hub/pull/284
- Название: `feat: add edited_message updates safely on current main`.
- Ветка: `integration/pr280-edited-message`.
- Merge commit / актуальный `main`: `6e51677e8c7dc2d01129b4d5bac6ebdd31deadea`.
- Перед merge все четыре проверки на финальном head `c4e9eb209df25b82b18ff9efaaae843898ab61a8` были успешны: Worker, Frontend, Control Center, Prisma Cloud deploy.
- Изменения: background dispatch `edited_message` после успешного редактирования текстового сообщения человеком; проверка plaintext conversation и активных участников-ботов; валидация метаданных в `BotService.createUpdate`; тесты dispatcher и BotService; обновление HTML/OpenAPI документации.
- Схема Prisma и миграции не менялись.
- Ветка `main` сейчас указывает на merge commit выше. На момент последней проверки post-merge workflow runs для push SHA не были возвращены GitHub connector; автоматический Worker deploy пока не подтверждён. Не считать деплой подтверждённым.

### Защита от повторной реализации

- PR #280 остаётся открытым Draft, но его функциональность `edited_message` уже перенесена и слита через PR #284. **PR #280 не сливать**: это повтор того же функционала, а не следующий этап.
- PR #283 — старый Draft документации по PR #282, основанный на прежнем main. Его handoff-сведения устарели после PR #284; не сливать без актуализации и проверки diff.
- PR #206 — отдельная незавершённая Android release-сборка (APK/AAB); не относится к следующему Bot API этапу.
- Уже реализованные в main Bot API возможности не дублировать: `forwardMessage`, `copyMessage`, `leaveChat`, `exportChatInviteLink`, `my_chat_member`, reply keyboard, inline commands/webhook, public commands, long polling, `allowed_updates` для пяти типов и теперь `edited_message`.

### Что уже покрывает текущий Bot API flow test

Файл `backend/worker/src/lib/bot-api-flow.test.ts` уже содержит HTTP/service-flow проверки:
- bot `sendMessage` через HTTP, создание incoming updates, `getUpdates` и offset acknowledgement;
- пробуждение long poll после появления update;
- `my_chat_member` при `leaveChat` и webhook dispatch;
- reply keyboard;
- экспорт существующей group invite link;
- `forwardMessage` и `copyMessage`;
- конфликт webhook и polling (HTTP 409).

Не переписывать эти сценарии заново. Существующие проверки сохранять и дополнять только отсутствующими сценариями.

### Точный следующий этап — HTTP-flow тесты для уже слитого edited_message

Это тестовый этап, не повторная реализация PR #284.

1. В тестовом окружении пройти реальный Worker HTTP route `PATCH /api/v1/messages/{uuid}` в plaintext conversation с активным bot member и проверить, что после успешного edit через `ctx.waitUntil` создаётся один `BotUpdate(type="edited_message")` с правильными `message_id`, `from_user_id`, `text`, `created_at`, `edited_at`.
2. Проверить E2EE/encrypted conversation: edit не должен создавать bot update. Не менять E2EE реализацию; использовать тестовые fixtures/mocks.
3. Проверить, что неуспешное редактирование, удаление сообщения и нетекстовый сценарий не создают `edited_message`.
4. Проверить совместный фильтр `getUpdates?allowed_updates=["edited_message","my_chat_member"]`: оба типа должны проходить, уже существующие типы не должны исчезнуть.
5. Добавлять только тесты и минимальные test seams, если они действительно нужны. Не менять production dispatcher, BotService, message mutation pipeline или публичные контракты, если тесты не выявят конкретный дефект.
6. Использовать только test DB/fixtures. Не читать, не подтверждать, не удалять и не изменять production `BotUpdate` queue; не использовать production bot token.
7. Перед PR сверить diff с текущим main и исключить повтор файловых изменений из PR #284. Запустить целевые Worker tests, typecheck, Wrangler dry-run и все CI workflows. Merge только после зелёных проверок и отдельной команды пользователя.

### Другие аудиторские заметки — не считать новым дефектом без повторной проверки

- Текущий `index.ts` уже передаёт `loadHistory` и `loadKnowledge` в `createBotAutoReplyHandler`, используя `loadBotConversationHistory` и `searchBotKnowledge`. Поэтому старое замечание аудита о том, что production invocation вообще не подключает history/knowledge, устарело для текущего main. Не начинать повторную интеграцию без воспроизводимого теста/дефекта.
- Следующим приоритетом после HTTP-flow тестов остаётся отдельный read-only аудит фактического runtime поведения Bot AI/knowledge retrieval, если он ещё не покрыт интеграционными тестами. Не смешивать его с текущим тестовым PR.

### Обязательные ограничения для следующего этапа

- Не менять E2EE/Signal/crypto keys/decrypted cache, message persistence, realtime-store, Local-First sync, linked devices, media, WebRTC или Prisma schema/migrations.
- Сохранить существующие Bot API функции и тесты; изменения небольшие и изолированные.
- Документ обновлять после каждого значимого merge, фиксировать точные SHA и подтверждать deploy только по успешному workflow.

## Current work — owner bot analytics (2027-01-01)

- Draft PR: #300 — https://github.com/masterklick1/sallam-welcome-hub/pull/300
- Branch: `feat/bot-owner-analytics`, based on verified `main` commit `e64d22843c687b5b6598b5156ca50032fdcf8431`.
- Added `BotDailyStat` schema model and idempotent additive migration `20270101090000_bot_daily_stats`.
- Added best-effort webhook delivery counters and latency recording after acknowledgement/backoff; analytics write errors are caught and logged without changing delivery return state.
- Added owner-only `GET /api/v1/bots/:botId/analytics?days=7|30`, with rate limiting and strict period validation.
- Message metrics use database counts and distinct conversation IDs; only PLAINTEXT, non-deleted messages are included. API response does not include message text or user IDs.
- Added Bot API client and collapsible analytics UI; new strings are localized in RU, EN, UZ, KK, TG.
- Added service tests for owner isolation, aggregate response and bots without runtime identity.
- No production migration or deployment has been run. Do not merge PR #300 or deploy until the owner explicitly approves.
- Pending: CI results, route-level tests for both router matchers, webhook metric recording/failure-isolation tests, and review of query semantics/performance before merge.


## Обновление дорожной карты — 2027-01-01 (после PR #300)

- Актуальный main: `9caa06281f6ada39d28c5574597c117baccbc0bd` (PR #300, owner bot analytics).
- Этап «Bot Owner Analytics» завершён: PR #300 слит; UI проверен владельцем на реальном боте. После тестового события показатели обновились: исходящие 5→6, AI 3→4, webhook delivered 0→1, failed 0, latency 34 ms, pending 0. Это подтверждает основной happy path; полный негативный сценарий webhook failure/timeout отдельно не подтверждён пользователем.
- Post-merge workflows 2027-01-01: Deploy SALLAM Worker #159 success; Prisma deploy #14 success; style generation #910 success. Worker workflow выполнил Apply database changes и применил `20270101090000_bot_daily_stats`; Worker deployed, version `5c50e71f-72fb-498e-8d24-b271e4c8f33b`. Prisma Compute production deploy также success. Это произошло автоматически после merge; не запускать повторный deploy/migration без необходимости.
- Следующий продуктовый этап: Bot API Polls — `sendPoll` / `stopPoll`, голосование и соответствующие Updates.
- Read-only аудит main: в `backend/worker/src/index.ts` методы `sendPoll` и `stopPoll` отсутствуют в allowlists; `backend/worker/src/lib/bot-runtime-service.ts` не содержит реализации poll API; `sallam/public/bot-api/openapi.json` не описывает Polls и среди supported allowed_updates перечисляет только message, edited_message, callback_query, inline_query. В `prisma/schema.prisma` нет моделей Poll/PollVote; `Message` имеет kind/text, но нет отдельной poll relation. Не пытаться эмулировать Poll только текстом сообщения.
- Для следующего этапа сначала зафиксировать контракт: `sendPoll` payload/validation, варианты ответа (2–10), single/multiple choice, anonymous default, закрытие через `stopPoll`, результат poll, запрет повторного голосования/правила смены голоса, поведение в E2EE (Polls должны быть отключены в encrypted conversations до отдельного E2EE дизайна), и update types (`poll`, `poll_answer`) для webhook/getUpdates. Предпочтительно аддитивное хранение с FK к Message/Conversation и уникальностью голоса по poll+user; миграция только additive/idempotent.
- После согласования контракта: отдельная ветка от актуального main; спроектировать schema/migration; service-level tests; HTTP flow tests token auth → sendPoll → user vote → poll_answer update → getUpdates/webhook → stopPoll; OpenAPI + RU/EN/UZ/KK/TG UI/client если нужен клиентский интерфейс; typecheck, Worker tests, frontend tests/build, Wrangler dry-run и все CI. Draft PR, остановиться до merge/deploy.
- Ограничения: не трогать обычную доставку, E2EE/Signal, `realtime-store.ts`, `MediaService`, `isHumanCallPair`, `sallam-user-gateway.ts`, Local-First sync, linked devices, WebRTC и платежи. Не читать/модифицировать production BotUpdate queue для тестов; использовать test fixtures/DB. Не сливать PR без явного разрешения; не применять миграцию и не деплоить вручную.


### Polls stage kickoff — 2027-01-01

- Created feature branch `feat/bot-api-polls` from verified main `9caa06281f6ada39d28c5574597c117baccbc0bd`. No implementation commits have been made yet.
- Read-only audit confirms no `sendPoll`/`stopPoll` routes or runtime service methods, no Poll/PollVote Prisma models, and no `poll`/`poll_answer` update types in the OpenAPI contract.
- Key integration points identified: `backend/worker/src/index.ts` method allowlists and runtime dispatch; `backend/worker/src/lib/bot-runtime-service.ts` token-authenticated runtime; `prisma/schema.prisma` Message/Conversation models; existing BotUpdate queue for webhook/getUpdates.
- Initial design constraint: keep polls out of E2EE conversations; use dedicated poll/vote persistence linked to a normal message rather than text-only emulation or overloading reply markup. Define vote replacement, anonymity, close races, deletion/expiry and update payloads before implementation.
- Documentation roadmap is proposed in PR #301 (Draft): https://github.com/masterklick1/sallam-welcome-hub/pull/301. Do not merge without explicit approval.


### Polls implementation progress — 2027-01-01

- Draft implementation PR #302: https://github.com/masterklick1/sallam-welcome-hub/pull/302
- Branch `feat/bot-api-polls`, final verified implementation head at last green CI: `59c71a859f4e006a5ffdb438e06b80644dd2489a`.
- Added `BotPoll` and `BotPollVote` models plus idempotent migration `20270101100000_bot_api_polls`.
- Added `sendPoll`, `stopPoll`, authenticated human vote route `POST /api/v1/polls/:pollId/vote`; vote changes replace the prior selection. Polls are plaintext-only. Anonymous by default; `poll_answer` omits `user_id` for anonymous polls.
- Added `poll` and `poll_answer` to supported update filters; update payloads enter existing BotUpdate queue for webhook/getUpdates. Added poll metadata to chat message history and OpenAPI method schemas.
- Added `bot-poll-service.test.ts`: validation, creation/update enqueue, anonymous identity privacy, and owner-scoped close.
- CI: backend #847 success; frontend #707 success at `59c71a859f4e006a5ffdb438e06b80644dd2489a`. Earlier failing assertions/type errors were corrected.
- Remaining review: route-level HTTP flow tests, confirm webhook/getUpdates behavior in an end-to-end test, and decide whether a dedicated poll vote UI is included in this stage. Realtime broadcast is now wired for vote and stop state changes. Poll display currently has question/options in the message text and structured poll metadata in history; dedicated UI still needs review.
- No merge, production migration or deployment was performed.


### Polls backend merged + frontend UI progress — 2027-01-01

- **Main commit:** `248ca9186220ff9991cc72427f7e2658d27b4d74` (PR #302 squash-merged).
- PR #302 implements Bot API polls: Prisma `BotPoll` / `BotPollVote`, additive/idempotent migration, `sendPoll`, `stopPoll`, authenticated human vote route `POST /api/v1/polls/:pollId/vote`, poll and poll_answer updates, history metadata, realtime broadcasts, OpenAPI and tests.
- Post-merge repository workflows on that merge commit completed: Worker Deploy #160 success; Prisma Deploy #15 success. These were automatic GitHub workflows; no manual production deployment or migration command was run.
- **Current UI PR:** #303 Draft, https://github.com/masterklick1/sallam-welcome-hub/pull/303
- Branch: `feat/poll-ui-voting`; verified head: `7428bbd9099d27f152d246b8a5c0942f3d1df288`.
- Frontend CI #726 passed on that exact head: npm install, TypeScript check, all Vitest tests (including E2EE media, poll payload mapping and poll realtime update tests), and production build all successful. Styles CI #935 also passed on the same head.
- UI includes poll message metadata mapping, localized RU/EN/UZ/KK/TG labels, option selection, vote counts/percentages, authenticated vote submission, closed/open state and `poll_updated` realtime handling.
- Earlier CI attempts exposed unterminated locale strings, test fixture typing, and a test import alias issue. Fixed through isolated commits; the current exact head is green.
- PR #303 remains Draft. Do not merge without explicit user approval. No production deploy/migration should be run manually.
- Added `sallam/src/lib/poll-message.ts` pure mapping/realtime helpers and `sallam/src/lib/sallam-chat-adapter.test.ts` coverage for vote counts, fallback counts, multi-answer mode, closed state, realtime updates and unrelated-message preservation.
- Next: review the full PR #303 diff; exercise poll display/vote/revote/close and realtime propagation against an integrated test environment; add/adjust tests if required. Ensure poll message rendering is restricted to plaintext and does not affect E2EE, ordinary message delivery, Local-First sync or unrelated chat flows.

### Poll UI merged + ballot privacy hardening — 2027-01-01

- PR #303 was merged after its exact head 7428bbd9099d27f152d246b8a5c0942f3d1df288 passed Frontend CI #726 and Styles CI #935. Merge commit: d197723228f4b53e12e39387795fd0d66457e75b.
- Post-merge Prisma Deploy #16 and Styles CI #936 both completed successfully on the merge commit. No manual deployment was performed.
- Main was then advanced by the generated styles commit to 1ae67f44b8b5ae716dbb16a4b9a0aaf4b12a9ffc.
- Follow-up privacy review found that chat history, incremental sync and full-message reload included individual ballot optionIds in poll metadata. The UI needs only aggregate counts; individual ballot selections should not be exposed to chat participants.
- Draft PR #304: https://github.com/masterklick1/sallam-welcome-hub/pull/304
- Branch fix/poll-history-aggregate-votes, current verified head: 4f6afbf285f1bb3a3560da3430a64b614cb34dbc.
- PR #304 sanitizes poll metadata in all three message read paths, returning only option voter counts and total_voter_count, with no votes array. Frontend mapper now reads aggregate voter totals when ballots are absent.
- CI on exact PR #304 head is green: Backend checks #853 (Worker + Control Center), Frontend CI #728, Styles CI #939. Worker typecheck, bundle validation, full tests, Prisma validation and migration SQL generation passed; frontend TypeScript, tests and production build passed.
- PR #304 remains Draft and unmerged. Do not merge without explicit user approval. No schema change, production deploy or migration.
- Remaining: inspect final PR #304 diff; consider a focused authenticated multi-user smoke test in a non-production test environment to verify poll vote/revote/realtime and closed-state propagation without exposing ballots. PR #301 roadmap remains Draft.
