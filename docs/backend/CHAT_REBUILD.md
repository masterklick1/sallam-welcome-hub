# SALLAM chat-core rebuild

## Goal

Build SALLAM as an independent, production-grade messenger for web and mobile web, with a premium full-app glassmorphism interface. Preserve the existing UI as the starting point, but replace the Tinode transport and data layer incrementally.

## Safety rules

- Phase 1 work happens on branch `sallam/rebuild-chat-core-phase-1`; subsequent phases use separate branches based on the latest `main`.
- Keep `main`, the current Lovable deployment, the current Tinode service, and existing user data untouched during development.
- Do not deploy the Worker, run production migrations, alter Cloudflare bindings/secrets, or publish Lovable changes without explicit approval.
- Do not remove Tinode dependencies or legacy adapters until feature parity is demonstrated and migration is explicitly approved.
- Never connect this project to any other project's database, Hyperdrive, Worker, bucket, or secrets.

## Current verified baseline

- Frontend: `sallam/`, React + Vite + Tailwind + Zustand.
- Existing UI already has desktop two-pane chat layout and mobile chat-list/chat-screen navigation.
- Current auth store and chat store call `getTinode()`; chat list, subscriptions, message history, sending, media upload, profile metadata, search, and logout are Tinode-backed.
- Current frontend dependency includes `tinode-sdk`.
- Backend: `backend/worker/`, Cloudflare Worker with Prisma/PostgreSQL adapter.
- Implemented Worker routes cover registration start/verify, login, refresh, logout, password reset, linked-device pairing/list/revoke, authenticated profile read/update, presence heartbeat, user search, contacts list/add, direct conversation list/create, message send/history/sync, typing state, and read receipts.
- Unimplemented areas include group conversation management, contact removal/block management, message edit/delete/reactions, attachment upload/download, server-pushed realtime/WebSockets, push delivery, and call signaling.
- Prisma schema already defines User, Device, Session, Contact, UserBlock, Conversation, ConversationMember, Message, Attachment, MessageReceipt, RegistrationAttempt, and VerificationChallenge.
- Resend email provider exists in the Worker code. Runtime configuration and database connectivity must be verified separately before any deployment.

## Target architecture

- Lovable hosts the web application and its responsive UI.
- Cloudflare Worker is the single public API boundary.
- Prisma/PostgreSQL stores identity, contacts, conversations, messages, receipts, and metadata.
- Cloudflare R2 stores private media objects; the Worker issues short-lived authorized upload/download access.
- Durable Objects (or an explicitly selected equivalent) manage per-conversation realtime fanout and connection presence. Persist messages to PostgreSQL before broadcasting.
- WebSocket events are hints/updates; durable message history and cursor-based sync remain authoritative.
- Push notifications are delivered through platform providers after device registration.
- Voice/video calling is a separate WebRTC signaling/media phase; do not claim calls are complete until TURN/STUN, signaling, permissions, and real-device tests pass.

## API implementation order

1. Identity: finish and verify registration/login/refresh/logout/profile/device/session contracts.
2. Contacts and privacy: user search, contact add/remove, block/unblock, profile visibility.
3. Conversations: direct chat creation, group creation, membership/roles, mute/archive/pin.
4. Messaging: send/list/history with cursor pagination, idempotency, replies, edits, deletes, reactions, delivery/read receipts.
5. Realtime: authenticated WebSocket ticket, membership validation, persist-before-broadcast, reconnect and cursor resync.
6. Media: private R2 uploads, MIME/size validation, signed access, thumbnails and attachment metadata.
7. Notifications: device tokens, preferences, delivery and retry.
8. Calls: WebRTC signaling, call state, TURN/STUN configuration and real-device validation.
9. Product extras: bots, channels, stories or other differentiating features only after core reliability.

## Frontend migration strategy

- Introduce typed API clients and domain interfaces behind adapters.
- Keep current screens and store contracts stable initially.
- Add a new backend adapter alongside Tinode; do not perform a big-bang replacement.
- Migrate one vertical slice at a time: auth -> contacts -> direct chat -> message history/send -> realtime -> groups -> media.
- Run unit, integration, typecheck, build, and manual browser/mobile checks for each slice.
- Keep a feature flag / reversible adapter selection until the new path passes acceptance tests.
- Remove Tinode only after parity, data/export strategy, rollback plan, and explicit approval.

## Acceptance gates

- No regression in current main branch or deployed app.
- Auth: registration verification, login, refresh rotation, logout, expired/revoked sessions.
- Messaging: two independent accounts can exchange messages; retries do not duplicate; history survives reload; delivery/read state is correct.
- Realtime: reconnect and offline catch-up work without message loss.
- Security: every conversation operation checks membership; blocked users cannot interact; private media is not publicly enumerable.
- Responsive UI: desktop, tablet, and narrow mobile layouts work.
- Operational: database backup/restore plan, migrations tested against isolated database, health/readiness and logs verified.
- No production deployment until the user explicitly approves.

## Current phase 1 status

- Existing backend already implements authenticated profile read, linked-device operations, and direct-conversation list/create with membership checks and pair-scoped advisory locking.
- Phase 1 adds the missing authenticated profile update contract for display name and bio; username and avatar storage remain outside this endpoint.
- The frontend API client exposes the profile update operation, but existing Tinode-backed screens are not switched over in this phase.
- The Worker is deployed separately from GitHub code changes. Any merge to `main` that changes `backend/worker/**` triggers the deployment workflow; do not merge or deploy until the user explicitly approves.

## Remaining phase 1 acceptance tasks

1. Run backend typecheck, unit tests, and Prisma validation in CI.
2. Verify profile update route authentication, field validation, and response contract.
3. Complete read-only runtime binding/configuration review without exposing secret values.
4. Add isolated-database integration coverage for profile, device, and direct-conversation flows before migrating the UI away from Tinode.
