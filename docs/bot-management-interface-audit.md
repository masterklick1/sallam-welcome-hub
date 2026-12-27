# SALLAM bot management interface audit

Audit base: `main` at the Bot API Inline Mode deployment commit (2026-12-27).
Scope: the owner-facing bot management screen and the corresponding bot-management/runtime API.
This is a source-code audit, not a live browser/device acceptance test.

## Existing owner-facing controls and their API paths

| UI control | Frontend action | Backend route | Source-level finding |
|---|---|---|---|
| Create bot | `createBot` | `POST /api/v1/bots` | Implemented; returns the bot and one-time API token. |
| Refresh/list bots | `listBots` | `GET /api/v1/bots` | Implemented. |
| Edit profile, welcome text, instructions, AI auto-reply | `updateBot` | `PATCH /api/v1/bots/:id` | Implemented; backend validates supported fields and updates bot sender display name. |
| Save settings | `handleSave` | same PATCH | Implemented with saving/success/error state. |
| Delete bot | `deleteBot` | `DELETE /api/v1/bots/:id` | Implemented; backend deactivates bot identity and removes active memberships while retaining message history. |
| Upload/list/delete knowledge documents | `uploadBotKnowledge`, `listBotKnowledge`, `deleteBotKnowledge` | `POST/GET/DELETE /api/v1/bots/:id/knowledge...` | Implemented for TXT, DOCX and PDF; backend limit is 1 MiB and 50 documents. PDF extraction may use the Workers AI binding. |
| Regenerate/revoke token | `regenerateBotToken`, `revokeBotToken` | `POST /tokens/regenerate`, `POST /tokens/revoke` | Implemented; token is returned to the UI only on creation/regeneration. |
| Set/delete webhook | `setBotWebhook`, `deleteBotWebhook` | `POST/DELETE /webhook` | Implemented; HTTPS and a 16–256 character secret are enforced by the backend. |
| Test update | `createTestUpdate` | `POST /updates/test` | Implemented as a synthetic Bot API update. It is not an end-to-end simulated user conversation. |
| Copy one-time token | Clipboard API | Browser clipboard | Implemented with success/failure feedback. |

## Confirmed gaps in the owner-facing screen

1. **Bot commands have no owner-facing editor.** The runtime already exposes `getMyCommands`, `setMyCommands` and `deleteMyCommands`, but `BotsScreen.tsx` has no command list, add/edit/delete form or API client methods for these operations.
2. **Polling has no guided setup/status panel.** The runtime exposes `getUpdates` and rejects polling while a webhook is configured. The owner screen does not explain the webhook-versus-polling choice, show polling instructions, or expose update queue status. Polling itself is intended for an external bot process, not a browser polling loop.
3. **The “Test” control needs clearer wording.** It creates a synthetic update (and triggers webhook delivery when a webhook is configured); it does not send a real message through a user/bot conversation. The UI should state exactly what it tests.
4. **Destructive credential actions need safer UX.** Token regeneration/revocation currently run directly from buttons without a confirmation step or a clear explanation that existing integrations may stop authenticating.
5. **Webhook removal needs a clearer consequence.** The owner-facing delete action does not offer the Bot API's `drop_pending_updates` choice or explain that pending updates may become available to polling after webhook removal.
6. **Operational state is incomplete.** The screen shows last webhook HTTP status/error/delivery time when present, but does not provide a clear webhook-vs-polling mode summary, pending update count, or a dedicated delivery/test result panel. The Bot API runtime already has `getWebhookInfo` for pending count and last error details.
7. **The create/manage screen mixes ordinary setup and developer credentials.** Credentials and webhook are collapsed under “Developer only”, which is a good start, but there is no equivalent guided setup for commands or polling.

## Backend capabilities verified in source

The Worker routes include owner-scoped bot CRUD, webhook setup/removal, test/incoming update creation, knowledge document operations, chat opening and inline-query submission. The Bot API runtime includes command management, polling/webhook methods, inline query and callback methods, message/media methods, chat/member methods and file retrieval. The absence of a screen control does not mean the underlying Bot API method is absent.

## Recommended implementation order

1. Add a compact owner-facing commands editor using the existing Bot API runtime methods, but expose it through owner-authenticated management endpoints (never ask users to paste their bot token into the SALLAM UI).
2. Add a webhook/polling status and setup guide, backed by an owner-scoped status endpoint. Do not implement browser-side long polling.
3. Rename and clarify the synthetic update test; show whether the update was queued and whether webhook delivery was attempted.
4. Add confirmation and consequence copy for token regeneration/revocation and webhook removal.
5. Add tests for each new owner-facing endpoint and UI action; verify responsive layouts and all supported locales.

## Safety boundaries

- Do not change message delivery, E2EE, linked-device sync, receipts or calls as part of this audit.
- Do not change the public Bot API contract unnecessarily.
- Keep DB migrations additive/idempotent; prefer no schema migration if existing BotCommand storage is sufficient.
- Keep work in small isolated PRs. CI must be green before any merge. Production deploy requires explicit approval.
