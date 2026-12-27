# SALLAM bot management interface audit

Audit revalidated against current `main` at `334080d2e3f1cb828157ab8ad1ed0670715f3b33` (2026-12-28).
Scope: owner-facing bot management screen and corresponding owner-scoped management/runtime API.
This is a source-code audit, not a live browser/device acceptance test.

## Existing owner-facing controls and API paths

| UI control | Frontend action | Backend route | Current finding |
|---|---|---|---|
| Create/list/update/delete bot | `createBot`, `listBots`, `updateBot`, `deleteBot` | `/api/v1/bots` | Implemented; delete retains message history and deactivates bot identity/memberships. |
| Bot command editor | `listBotCommands`, `saveBotCommands` | `GET/PUT /api/v1/bots/:id/commands` | Already implemented on current main: list, add, edit, remove locally, save complete list; max 100, command 1–32 lowercase alphanumeric/underscore chars, description 1–256 chars. |
| Update queue status | `getBotUpdateQueueStatus` | `GET /api/v1/bots/:id/updates/status` | Already implemented on current main: webhook/polling mode, pending count, oldest pending update, attempts/retry/error and last webhook delivery fields. UI refreshes periodically. |
| Profile, welcome text, instructions, AI auto-reply | `updateBot` | `PATCH /api/v1/bots/:id` | Implemented with backend validation. |
| Knowledge documents | `uploadBotKnowledge`, `listBotKnowledge`, `deleteBotKnowledge` | `POST/GET/DELETE /api/v1/bots/:id/knowledge...` | Implemented for TXT, DOCX and PDF; backend limits and storage binding are enforced. |
| Token regenerate/revoke | `regenerateBotToken`, `revokeBotToken` | `POST /tokens/regenerate`, `POST /tokens/revoke` | Implemented; token shown only at creation/regeneration. Current UI handlers do not ask for confirmation before these credential actions. |
| Webhook set/delete | `setBotWebhook`, `deleteBotWebhook` | `POST/DELETE /webhook` | Implemented; HTTPS and secret length validation enforced. Current delete handler does not ask for confirmation or explain pending-update consequences. |
| Synthetic test update | `createTestUpdate` | `POST /updates/test` | Implemented. It creates a synthetic Bot API update; it is not a real user-to-bot conversation. |
| Copy one-time token | Clipboard API | Browser clipboard | Implemented with success/failure feedback. |

## Revalidated findings

The earlier audit incorrectly described the command editor and queue status panel as missing. Both are present in current `main` and have owner-scoped backend endpoints plus service validation/tests. Do not implement these features again.

Remaining source-level UX gaps:

1. **Synthetic test clarity/result.** The handler creates a synthetic update and refreshes queue status, but the action/result should make clear that it is not a real conversation. Show whether webhook delivery is configured/attempted and the resulting queue/delivery state without implying a real user message was sent.
2. **Credential-action confirmation.** Token regeneration and revocation handlers execute without confirmation. Explain that existing integrations may immediately stop authenticating; show the new token only once after successful regeneration.
3. **Webhook removal consequences.** Confirm before removal and explain that queued updates remain available for polling after webhook removal; do not silently discard pending updates.
4. **Polling guide.** Queue mode/status exists, but a short nontechnical guide should explain that polling is performed by an external bot process, not by a browser tab, and that webhook and polling are mutually exclusive.
5. **Accessibility/localization acceptance.** Verify command editor, queue panel and confirmations at mobile widths and in every supported locale. Ensure validation errors and save states are announced accessibly.

## Backend capabilities and safety

- Owner-scoped commands endpoints validate unique command names and descriptions and persist to the existing `Bot.commands` JSON field. No schema migration is required for this feature.
- Queue status reads aggregate/pending update metadata; it does not require exposing message contents.
- Do not ask users to paste bot API tokens into the SALLAM UI.
- Keep the public Bot API contract stable unless a concrete defect requires a separate change.
- Do not change message delivery, E2EE, linked-device sync, receipts, media or calls as part of this UX work.

## Recommended next implementation order

1. Add explicit confirmation and consequence copy for token regeneration/revocation and webhook removal.
2. Clarify the synthetic test label/result and display the real queue status returned by the existing endpoint.
3. Add a compact webhook-versus-polling guide using the existing queue status; never implement browser-side long polling.
4. Add focused UI tests and verify responsive layouts and all supported locales.

## Validation boundaries

- This is a source audit only; no live browser/device acceptance test was performed.
- Current main includes the command editor, owner-scoped command endpoints, queue status endpoint and service tests.
- No runtime, UI, database, messaging, E2EE, device-sync, receipt or call code was changed by this documentation update.
- Keep work in small isolated PRs. CI must be green before any merge. Production deploy requires explicit approval.
