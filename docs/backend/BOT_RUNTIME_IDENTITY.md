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

Keep the feature behind a server-side bot-runtime capability flag until all isolation tests pass. Do not enable it by default, apply the migration, deploy, or merge without explicit approval.
