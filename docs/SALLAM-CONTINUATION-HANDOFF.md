# SALLAM — Continuation Handoff

> Рабочий журнал для продолжения разработки в новом чате. Обновлять после каждого существенного шага: что проверено, что изменено, текущий статус, что осталось и точный следующий шаг. Не считать гипотезы подтверждёнными фактами.

**Дата обновления:** 2026-12-27 (добавлена проверка Prisma Postgres)  
**Основной репозиторий:** `masterklick1/sallam-welcome-hub`  
**Основная ветка:** `main`  
**Последний подтверждённый commit main:** `871251272f6412ad5fa9378d42d108023f11d58a`  
**Handoff PR:** [#266](https://github.com/masterklick1/sallam-welcome-hub/pull/266) (draft; журнал ведётся в этой ветке).
**Cloudflare account:** SALLAM production account (ID хранится в рабочем контексте; секреты в документацию не записывать).

## Правила работы — обязательно

- Все изменения — небольшими изолированными PR; не коммитить напрямую в `main`.
- Не сливать PR и не деплоить без разрешения пользователя.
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

### Диагностический PR #267 — merged

- PR #267 merged squash в `main`: commit `334080d2e3f1cb828157ab8ad1ed0670715f3b33`.
- PR CI run `52146848481` — success, оба job зелёные.
- Production deploy workflow `52152549759` (Deploy SALLAM Worker) запущен после merge; последний статус на момент записи — `in_progress`, этап typecheck. Deployment пока не подтверждён.

### Диагностический PR #267

- [PR #267](https://github.com/masterklick1/sallam-welcome-hub/pull/267) — draft, branch `diagnostics/prisma-db-endpoint-classification`.
- Добавлен безопасный классификатор endpoint: `prisma-pooled`, `prisma-direct`, `other`, `missing`, `invalid`.
- `/ready` отдаёт только класс endpoint; полный URL, hostname, логин, пароль и query параметры не раскрываются.
- Добавлены unit tests для всех классов.
- Изменены только `database.ts`, `database.test.ts`, `index.ts`; никаких секретов, DB или рабочих подсистем не меняли.
- CI run `52146848481` завершился `success`: `worker` и `control-center` jobs зелёные; Prisma generate, typecheck, tests, Prisma validate и migration SQL generation — success. PR #267 переведён в Ready for review, mergeability clean. Merge и production deploy не выполнялись.

### Следующие шаги

1. Продолжить read-only диагностику: собрать свежие логи `sallam-api` и `sallam-control-center`, сопоставить request timestamps, path, wall time и ошибки.
2. Проверить hostname `DATABASE_URL` безопасным способом: временная диагностическая ветка может вернуть только `pooled/direct/unknown` (или только host class), никогда полный URL, username, password или query parameters. Сопоставить результат с Prisma recommendation.
3. Сравнить HTTP DB lifecycle с cron и Durable Object lifecycle. Проверить, не закрывается ли/не создаётся ли слишком много пулов и нет ли concurrency/connection pressure.
4. Не делать массовый рефакторинг database layer. Если причина подтверждена — предложить минимальный изолированный PR с тестами, сохранив прежний lifecycle всех критичных подсистем.
5. После изменения проверить Worker CI и тесты. Не merge без явного разрешения пользователя; после разрешённого merge проверить Cloudflare deploy.
6. Проверить Control Center после успешного deploy: `/health`, `/ready`, `/api/metrics` и реальные агрегированные значения.

## Другие открытые задачи / PR

- PR #255 — draft: аудит интерфейса управления ботами (`audit/bot-management-interface`). Это отдельная задача, не смешивать с DB connectivity.
- Уточнять актуальный статус PR/CI через GitHub непосредственно перед действиями: этот файл не заменяет live-проверку.

## Последний рабочий шаг (2026-12-27)

- Повторно исследованы production telemetry и исходники Prisma/Worker.
- Подтверждён PostgreSQL connection timeout; найдены новые Prisma clients на readiness и metrics paths и 14 параллельных count-запросов в метриках.
- Никаких runtime изменений, миграций, секретов или production настроек на этом шаге не меняли.
- Следующий шаг: безопасно выяснить фактический тип/режим PostgreSQL endpoint и сравнить connection lifecycle; затем выбрать минимальный фикс на основании доказательств.

## Как продолжать в новом чате

Сначала прочитать этот файл целиком и проверить текущий `main`, открытые PR и CI в GitHub. Продолжить с раздела «Следующие шаги» текущей задачи. Не просить пользователя повторять уже зафиксированный контекст. После каждого существенного действия обновить этот файл в отдельном PR.
