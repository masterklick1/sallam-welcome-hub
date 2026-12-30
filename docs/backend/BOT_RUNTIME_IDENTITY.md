# SALLAM Bot Runtime — conversation identity design

Status: proposed implementation contract for the next isolated stage.
Parent: PR #207 (native bot management) and PR #208 (token-authenticated Bot API).
This document does not change production behavior.

## Non-negotiable compatibility boundary

- Do not change the existing `Message.senderId` foreign key or make it nullable.
- Do not route bot traffic through a human owner's identity.
- Do not replace or refactor the existing human chat send, media, E2EE, device-sync, receipt, or realtime pipelines.
- Keep all schema changes additive and idempotent.
- Do not run migrations or deploy from this work branch.

## Identity model

A bot needs a first-class SALLAM sender identity so existing messages can continue to use the established `Message.senderId -> User.id` relation without pretending that the bot is its owner.

Proposed additive representation:
1. Add `User.isBot Boolean @default(false)`.
2. Add a nullable unique `Bot.runtimeUserId` relation to `User.id`; the runtime user is created transactionally with its Bot record and is owned by the same human account.
3. Runtime users are non-login principals. They must never receive human sessions, devices, password reset, email/phone verification, or E2EE device keys.
4. The bot token authenticates the Bot record, then the runtime resolves the associated runtime user. Human owner session tokens are never accepted by Bot API methods.
5. Bot display name and username are mirrored onto the runtime principal using a single transactional update, with collision-safe reserved namespace rules. Deleting a bot removes only its bot principal and bot-owned memberships/conversations according to explicit retention policy; it must not delete or cascade the human owner's data.

## Required isolation audit before enabling bot principals

Every human-facing user discovery and identity surface must explicitly exclude bot principals:
- login and registration / password reset;
- user search, contacts, public profile and privacy;
- media/avatar endpoints;
- contact creation, blocking and group invites;
- call creation and call signaling;
- device registration, device linking, E2EE key bundles and key lookup;
- presence and typing;
- admin/user analytics and user counts.

The current code audit identified direct touchpoints in:
- `AuthService` (login and session issuance);
- `ChatService.searchUsers/listContacts/addContact/createDirectConversation`;
- `MediaService` profile/avatar access;
- `PrivacyService`;
- password reset and account security services;
- group member addition and call-related services.

Do not assume a default `isBot=false` is sufficient: all public discovery paths need explicit filters and regression tests.

## Conversation and messaging contract

- A human starts a bot conversation through a human-authenticated endpoint. The server verifies the bot is active, the human is allowed to message it, and creates/reuses a DIRECT conversation with human and bot runtime principal memberships.
- Bot conversations are always plaintext in this first release. Reject E2EE conversations for bots rather than weakening E2EE or introducing bot access to private device keys.
- Bot API `sendMessage` requires bot token, target conversation/chat ID, text and optional reply metadata. The server verifies the bot runtime principal is an active member of that exact conversation. It cannot send to arbitrary user IDs or conversations.
- Reuse the existing message persistence, idempotency, membership validation, attachment, receipt and realtime fan-out primitives where their contracts allow. Extract a narrow shared internal message-write primitive only if necessary; do not duplicate or replace the normal human send path.
- Each bot send requires a stable client request ID, bounded payload size, rate limits, and audit metadata. A retry with the same request ID must not create a duplicate message.
- Bot incoming updates are generated only for conversations in which that bot is an active member. Update delivery uses the existing webhook/polling queue and acknowledgement rules.
- Bot API reads are scoped to the bot's own conversations and bounded history. Never expose another conversation by guessing its UUID.

## Required tests before merge

1. Human login cannot authenticate a bot principal; bot token cannot authenticate a human.
2. Bot principal is invisible to human search, contacts, password reset, device linking, E2EE, and calls.
3. Only bot membership permits sending/reading; owner identity cannot be impersonated.
4. Cross-bot and cross-conversation access is denied.
5. Message idempotency, reply references, receipts, realtime fan-out, update ordering and webhook/polling acknowledgement.
6. Existing human chat, media, E2EE, device-link and call suites remain green.
7. Prisma schema validation, generated client, migration idempotency and full backend/frontend CI.

## CI requirements

Backend CI must run for stacked pull requests targeting another feature branch as well as pull requests targeting `main`. Frontend CI is required only when frontend paths are changed in the pull request diff.

## Rollout

Bot management routes (`/api/v1/bots`), bot-token runtime routes (`/api/v1/bot-api/*`), message-to-bot update generation, and scheduled webhook dispatch are all disabled unless the Worker environment variable `BOT_RUNTIME_ENABLED` is exactly `true`. The committed Wrangler default is `false`; with the flag off, ordinary chat traffic does not query the new Bot tables. The production deploy workflow applies pending additive Prisma migrations before deploying Worker code. Enabling this flag is a separate operator action after the isolation and deployment checks pass. Do not enable it by default, apply production migrations, deploy, or merge without explicit approval.
## Webhook delivery contract

The initial Bot API uses a custom, explicitly documented signature contract so the raw webhook secret never needs to be stored:

- `secret_token` is accepted only over HTTPS and is 16–256 characters.
- SALLAM stores the lowercase hexadecimal SHA-256 digest of `secret_token`.
- `X-Sallam-Signature` is `sha256=` followed by the lowercase hexadecimal HMAC-SHA256 of the exact UTF-8 JSON request body. The HMAC key is the 64-byte UTF-8 encoding of the stored lowercase hexadecimal SHA-256 digest (not the raw secret and not the 32 digest bytes).
- `X-Sallam-Bot-Id` identifies the bot; `X-Sallam-Update-Id` is the stable per-bot update ID. Consumers should deduplicate using the pair `(bot_id, update_id)`.
- A 2xx response acknowledges and removes the update. Non-2xx responses and network failures retain it and schedule exponential retry, starting at one minute and capped at one hour.
- Delivery is at-least-once, not exactly-once. A receiver may see a duplicate if it processed the request but the Worker failed before acknowledging it. Receivers must be idempotent.
- Per-bot delivery is ordered by ascending `update_id`. A delayed or leased oldest update blocks later updates for that bot; other bots continue independently.
- The Worker claims an update with a short database lease transaction, performs HTTP outside the transaction, then acknowledges or schedules retry in a second short transaction. An expired lease allows recovery after Worker termination.
- Webhook delivery and long polling are mutually exclusive. Disable the webhook before calling `getUpdates`.

This signature scheme is SALLAM-specific and is not compatible with Telegram's `X-Telegram-Bot-Api-Secret-Token` header. Clients must follow the contract above.

## Sending media from bots

The bot API exposes three authenticated multipart-free binary upload methods. Send the raw file bytes as the HTTP request body; set `Content-Type` to the actual file MIME type and `X-File-Name` to the URL-encoded original filename.

- `POST /api/v1/bot-api/sendPhoto?chat_id=...&client_message_id=...` — image MIME types only.
- `POST /api/v1/bot-api/sendVideo?chat_id=...&client_message_id=...` — video MIME types only.
- `POST /api/v1/bot-api/sendDocument?chat_id=...&client_message_id=...` — any file type already allowed by SALLAM media validation.
- `POST /api/v1/bot-api/sendAudio?chat_id=...&client_message_id=...` — audio MIME types supported by SALLAM media validation.
- `POST /api/v1/bot-api/sendVoice?chat_id=...&client_message_id=...` — OGG or WebM voice recordings.

Optional query parameters: `caption` (up to 4000 characters) and `reply_to_message_id`. Audio and voice messages use the existing `AUDIO` and `VOICE` message kinds respectively.

All methods require the bot Bearer token and a stable `client_message_id`. Uploads use the existing private R2 staging and attachment commit flow, enforce the existing 20 MB limit and MIME/signature checks, and create messages through ChatService. Encrypted conversations remain unavailable to these plaintext Bot API methods; E2EE media transport is unchanged.


## Inline keyboards and callback queries

Bot-authored text messages may include an optional `reply_markup` object:

```json
{
  "inline_keyboard": [[
    { "text": "Confirm", "callback_data": "confirm:yes" },
    { "text": "Documentation", "url": "https://example.com/docs" }
  ]]
}
```

Inline keyboards support callback-data and HTTPS URL buttons only. They accept 1–8 rows, 1–8 buttons per row, at most 64 buttons total, button labels up to 64 characters, and callback data up to 64 UTF-8 bytes. Unsupported fields, ambiguous actions, non-HTTPS links and oversized layouts are rejected.

`sendMessage` also supports a text-only reply keyboard:
```json
{
  "keyboard": [["Option A", "Option B"], ["Help"]],
  "resize_keyboard": true,
  "one_time_keyboard": true
}
```
Reply keyboards accept 1–8 rows, 1–8 buttons per row, at most 64 buttons, and labels up to 64 characters. Buttons are plain text (a string or an object containing only `text`); URL, contact, location and other special button actions are not supported. `remove_keyboard: true` clears the current reply keyboard. The client renders the latest bot reply keyboard above the composer in plaintext SALLAM chats; tapping a button sends its text as an ordinary user message. One-time keyboards hide locally after a successful tap. All markup variants are stored in the existing additive `BotMessageMarkup` row and returned as `reply_markup` in message sync and realtime payloads; the human message write schema and E2EE transport are unchanged.

When a human taps a callback-data button, the authenticated client posts `{ "message_id": "...", "data": "..." }` to `POST /api/v1/bot-callbacks/answer`. The Worker verifies active conversation membership, plaintext mode, active bot ownership and that the exact callback data exists on that message's stored keyboard. It then queues a durable `callback_query` update for that bot; webhook delivery uses the existing leased retry pipeline, while polling clients receive it through `getUpdates`. URL buttons open directly and do not generate callback updates.


## Callback query answers and keyboard editing

The Bot API now supports:

- `POST /api/v1/bot-api/answerCallbackQuery` with `callback_query_id`, optional `text` (up to 200 characters), and optional `show_alert` boolean. Callback query IDs are scoped to the authenticated bot, expire after 15 minutes, and may be answered repeatedly without changing the original answer. The first answer is relayed in realtime to the person who tapped the button; `show_alert` opens an alert and `text` is shown in the chat. Unknown or expired IDs return 404.
- `POST /api/v1/bot-api/editMessageReplyMarkup` with `message_id` and `reply_markup`. It can replace the inline keyboard or remove it by passing `null` (or an empty `inline_keyboard`). Only the authenticated bot's own, active, plaintext text messages can be changed. The existing keyboard validation rules still apply.

Callback query receipts are stored separately from the delivery queue so answering still works after webhook acknowledgement or polling offset cleanup. Repeated answers are idempotent and do not send duplicate realtime notices. Expired receipts are pruned opportunistically when a new callback query is created. These additions do not alter ordinary human message writes or E2EE behavior.

## Editing media captions

The Bot API also supports `POST /api/v1/bot-api/editMessageCaption` with `message_id` and `caption` (a string up to 4000 characters). An empty string clears the caption. It only edits an active media message (photo, video, audio, voice, or document) authored by the authenticated bot, with an attachment in a plaintext conversation where the bot is still an active member. The attachment itself is not replaced or re-uploaded. E2EE messages and text-only messages cannot be edited through this method. Successful edits are relayed to active conversation members through the existing `message_updated` event.

## Chat actions

The Bot API supports `POST /api/v1/bot-api/sendChatAction` with JSON `{ "chat_id": "...", "action": "typing" }`. The bot must be an active member of the target conversation. The Worker records the existing short-lived typing state through `ChatService`; it expires automatically after seven seconds. At this stage, `typing` is the only supported action. Upload/recording indicators are intentionally rejected until SALLAM has corresponding user-visible states. This method does not create a message, alter receipts, or change E2EE behavior.

## Bot file retrieval

Bots can inspect and download attachments from messages in conversations where they are active members:

- `GET /api/v1/bot-api/getFile?file_id=...` returns `file_id`, `file_unique_id`, `file_name`, `mime_type`, `file_size`, and a relative `file_path`.
- `GET /api/v1/bot-api/downloadFile?file_id=...` streams the original file bytes. Send the bot Bearer token with the request; the returned `file_path` is relative to the SALLAM API base URL.

Both methods re-check that the attachment belongs to a non-deleted message in a plaintext conversation where the bot is still an active member. Unknown, deleted, foreign-chat, and E2EE attachments are not exposed. Download authorization is checked again when the bytes are streamed. No public or long-lived file URL is created.


## Inline queries (initial article-result API)

Authenticated SALLAM clients can start an inline query for an active bot with
`POST /api/v1/bots/{bot_id}/inline-query` and JSON
`{ "query": "weather", "offset": "" }`. The route requires a human SALLAM
session, accepts a query up to 256 characters and an optional pagination offset
up to 64 characters, and is limited to 20 queries per user per bot per minute.
It creates a short-lived (15-minute) query receipt and queues an ordered
`inline_query` bot update. The update contains only the requester's public
SALLAM ID, username and display name; no email, phone or private profile data.

A bot answers with `POST /api/v1/bot-api/answerInlineQuery` and
`{ "inline_query_id": "...", "results": [...] }`. The first release accepts
up to 50 unique `article` results. Each result has an ID, title, optional
description and HTTPS URL, and `input_message_content.message_text` (1–4000
characters). Optional `cache_time` is 0–300 seconds (default 0),
`is_personal` is a boolean, and `next_offset` is at most 64 characters.
Unsupported result types and unknown fields are rejected. The first valid
answer wins; repeated answers are idempotent and do not emit duplicate realtime
events. Results are sent to the requesting user only via the
`bot_inline_results` realtime event. Expired or cross-bot query IDs return 404.

The SALLAM client includes the inline composer integration and result picker. `getMe.supports_inline_queries` is therefore `true` for this runtime.


## Supported incoming Updates

The production Bot API currently generates these update types:

- `message`: a new message in a conversation with the bot. The update carries the message payload.
- `callback_query`: a callback button click. The payload includes `id`, `from_user_id`, `chat_id`, `message_id`, `data`, and `created_at`.
- `inline_query`: an inline request. The payload includes `update_id`, `type`, `id`, `from` (public SALLAM ID, username and display name), `query`, and `offset`.
- `my_chat_member`: the bot's own group membership was added, removed, or its role changed. The payload includes the group, public actor profile, and old/new bot membership statuses.

`getUpdates.allowed_updates` accepts `message`, `edited_message`, `callback_query`, `inline_query`, and `my_chat_member`. `edited_message` is accepted by the filter but is not generated yet. Unsupported names are rejected with HTTP 422.


## Bot API request limits

Authenticated token-based `/api/v1/bot-api/*` requests are guarded by Cloudflare Workers Rate Limiting bindings, keyed by the authenticated bot ID:

- 600 requests per 60 seconds per bot per Cloudflare location across the Bot API.
- 120 POST requests per 60 seconds per bot per Cloudflare location.
- 120 `getUpdates` polling requests per 60 seconds per bot per Cloudflare location.
- 20 media uploads per 60 seconds per bot per Cloudflare location (`sendPhoto`, `sendVideo`, `sendDocument`, `sendAudio`, `sendVoice`).

A request consumes the general allowance; POST requests also consume the write allowance; `getUpdates` also consumes the polling allowance; media uploads consume the general, write, and media allowances. A rejected request returns HTTP 429 with `Retry-After: 60`. Missing or unavailable limiter bindings fail closed with HTTP 503 so production cannot silently run without the configured protection.

Cloudflare's built-in Rate Limiting binding is approximate and counts independently per Cloudflare location; it is an abuse guard, not a strict global quota. A strict cross-location quota would require a dedicated coordination service and is deliberately outside this change. Polling clients have a 600-request/minute general allowance per Cloudflare location; the existing inline-query limit (20 per requester per bot per minute) remains separate.

These limits apply to authenticated bot-token API methods. They do not change human-session bot-management routes, message dispatch, queue acknowledgement, E2EE, linked devices, realtime, media storage, or calls. No database migration is required.


## Long polling for getUpdates

- `GET /api/v1/bot-api/getUpdates` accepts `timeout` in seconds, from 0 to 25; default is 0 to preserve existing immediate-response behavior.
- With `timeout > 0`, the Worker checks for matching updates immediately, then waits and checks again until an update arrives, the timeout expires, or the HTTP client disconnects. It uses bounded polling intervals that grow from 250 ms to 1 second.
- The positive `offset` acknowledgement is applied once before waiting: records with `updateId < offset` are deleted, as in the existing Bot API contract. Clients must still persist/process an update before advancing to `update_id + 1`.
- A webhook and polling remain mutually exclusive. A configured webhook returns HTTP 409 without waiting.
- `allowed_updates` filtering is preserved. Only `message`, `edited_message`, `callback_query`, `inline_query`, and `my_chat_member` are accepted.
- The timeout is capped at 25 seconds to leave response/transport headroom. Clients should set their own HTTP request timeout above 25 seconds (the Python guide uses 35 seconds).
- No DB schema changes or migrations are required. The implementation only reads the existing BotUpdate queue; no acknowledgement/deletion occurs beyond the caller-supplied offset.


## SALLAM client bot commands

An authenticated human SALLAM session can read the command list of any active public bot with
`GET /api/v1/bots/{bot_id}/public-commands`. The route returns only the bot's public
`commands` array and does not expose owner details. The existing owner-only
`GET /api/v1/bots/{bot_id}/commands` and `PUT /api/v1/bots/{bot_id}/commands`
management routes remain owner-scoped. The SALLAM composer loads public commands for
a direct bot conversation and offers slash-command filtering without intercepting
ordinary message sends or inline `@bot` queries.

When a human starts an inline query for a bot with a configured webhook, the Worker
schedules immediate webhook delivery under the bot owner's identity using
`ExecutionContext.waitUntil`; the public receipt remains unchanged and contains
no owner identifier. Polling bots continue to receive the queued update through
the existing polling path. The 15-minute retention cron also purges expired
`BotCallbackQuery` and `BotInlineQuery` receipts independently; failures in
either receipt table do not prevent the other cleanup.


## Bot API parity — Stage 2 (in progress)

The isolated `feat/bot-api-parity` branch starts from the verified post-PR-281
`main` commit `1191b5b340b70bbbc905fe9148f353729c1c6273`.

Implemented first slice:
- `POST /api/v1/bot-api/forwardMessage` and `copyMessage` are routed through
  the existing authenticated Bot API request/write rate limits.
- Both source and destination chats must have an active membership for the
  bot runtime principal. Both must be plaintext; E2EE transfer is rejected
  with HTTP 400 before message content is loaded.
- The source message is read without selecting sender identity. Forwarding
  uses the existing `Message.isForwarded` flag, so the source author's name
  is not copied into the new message. Copying omits that flag.
- Existing attachment storage keys and metadata are reused for safe server-side
  attachment copying; media rate limiting is additionally applied when the
  source message has attachments.
- `client_message_id` is validated when supplied. If omitted, the Worker
  generates a unique ID for the request; callers that need retry idempotency
  must provide and reuse their own ID.
- No schema change, migration, E2EE, MediaService, realtime-store, or normal
  message-delivery pipeline changes were made.

System messages (`kind: SYSTEM`) are excluded from the source-message lookup and
cannot be forwarded or copied.

Validation still pending: run Worker tests/typecheck and verify the rendered
forwarded marker in the SALLAM client before treating this slice as complete.
Additional Stage 2 work:
- `leaveChat` marks only the bot's active group membership as left; it does not delete messages or history. Private chats are rejected.
- `exportChatInviteLink` reuses the existing group invite code and requires OWNER/ADMIN membership; it does not generate or rotate links.
- `getUpdates.allowed_updates` uses a shared allowlist: `message`, `edited_message`, `callback_query`, `inline_query` and `my_chat_member`. Webhook-side `allowed_updates` is explicitly rejected for now because the Bot schema has no persisted filter field; no migration was added.
- `my_chat_member` updates are queued when a bot is added to a group, removed, leaves, or has its member/admin role changed. Update IDs use the existing per-bot transactional counter.
- `sendMessage.reply_markup` supports text reply keyboards with `resize_keyboard`, `one_time_keyboard` and `remove_keyboard`. The client shows the latest keyboard above the composer only in plaintext SALLAM chats; button taps send ordinary text.

HTTP-flow tests for the newly added Stage 2 routes and final regression validation remain pending.
