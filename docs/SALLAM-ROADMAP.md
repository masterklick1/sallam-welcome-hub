# SALLAM — Product & Engineering Roadmap

**Updated:** 2027-01-02  
**Repository:** `masterklick1/sallam-welcome-hub`  
**Main baseline:** `f0b94eed55e33d6cb8fca1d018c5be49daf08543`  
**Current active stage:** Bot Knowledge Base — owner-triggered embedding backfill and documentation

This roadmap is the durable index of completed stages, the current stage, acceptance criteria, and operating constraints. The detailed chronological engineering record remains in [SALLAM-CONTINUATION-HANDOFF.md](./SALLAM-CONTINUATION-HANDOFF.md).

## Operating rules

- Work in small isolated branches and Draft PRs; never commit feature work directly to `main`.
- Before merge, inspect the final diff and verify every required CI check on the exact head SHA.
- Do not merge a PR without the user's explicit instruction.
- Do not manually deploy production or apply migrations without explicit approval. Check post-merge workflows because repository automation may deploy on push.
- Database changes must be additive and idempotent.
- Preserve existing functionality and tests; no broad refactors.
- Never request or expose tokens, passwords, database URLs, signing secrets, or other credentials.
- Keep E2EE/Signal, crypto keys/caches, ordinary message delivery, `realtime-store.ts`, `MediaService`, `isHumanCallPair`, `sallam-user-gateway.ts`, Local-First sync, linked devices, WebRTC, and payments outside scope unless the user explicitly requests a separately scoped change.
- Use test databases and fixtures. Never manipulate production bot update queues for tests or diagnostics.
- Update this roadmap and the continuation handoff after each meaningful stage.

## Completed stages

### Bot API foundation and parity increments

Previously merged capabilities include token-authenticated Bot API, webhook delivery, polling and long polling, update filtering, messages, callback queries, inline queries, commands, chat administration, media methods, forwarding/copying, edited-message events, and related rate limits. See the continuation handoff for exact PRs, commits, test coverage, and historical deployment evidence. Do not reimplement existing methods.

### Bot Owner Analytics — complete

- PR: [#300](https://github.com/masterklick1/sallam-welcome-hub/pull/300)
- Merge commit: `9caa06281f6ada39d28c5574597c117baccbc0bd`
- Added `BotDailyStat`, idempotent migration, best-effort webhook metrics, owner-only analytics API, UI and RU/EN/UZ/KK/TG translations.
- Owner manually verified the UI with a live bot: outgoing messages and AI replies increased after sending a test message; webhook delivered increased from 0 to 1, failures remained 0, average latency showed 34 ms, queue was 0.
- Post-merge automation on 2027-01-01: Worker deploy #159 success (migration applied and Worker deployed), Prisma deploy #14 success, style generation #910 success. Worker version: `5c50e71f-72fb-498e-8d24-b271e4c8f33b`.
- Do not repeat migration or deployment without a concrete reason and explicit approval.

## Completed stages — current main

### Bot API Polls — complete
- PR #302, merge commit `248ca9186220ff9991cc72427f7e2658d27b4d74`.
- Poll creation, authenticated voting, close, `poll` / `poll_answer` updates, persistence and realtime support are merged.
- Follow-up UI and deduplication are complete (follow-up commit `3d960f5`); PR #303 is no longer an active Draft item.

### Bot Owner Analytics — complete
- PR #300, merge commit `9caa06281f6ada39d28c5574597c117baccbc0bd`.
- Owner-only analytics API, UI and five locales are merged. Live verification and post-merge workflow success are recorded in the continuation handoff.

### Hybrid RAG — complete
- PR #312, merge commit `f0b94eed55e33d6cb8fca1d018c5be49daf08543`.
- Multilingual embeddings use the existing Workers AI binding and PostgreSQL `BYTEA`; lexical fallback remains available. Migration and Worker deployment completed successfully.
- Existing `BotKnowledgeService.backfill()` is owner-scoped and bounded; this stage adds an explicit owner-facing trigger for older READY documents.

### Current stage — Bot Knowledge backfill and documentation
- Add `POST /api/v1/bots/:botId/knowledge/backfill` with owner authentication, rate limiting, strict 1–200 limit validation and AI/storage configuration checks.
- Add the client helper and localized owner UI action (RU/EN/UZ/KK/TG).
- Document existing Bot API methods `forwardMessage`, `copyMessage`, `leaveChat`, and `exportChatInviteLink` in OpenAPI.
- Keep this work isolated: no schema/migration/Wrangler changes, no mass backfill, no production migration or deploy.
- Validate Worker and client tests/typechecks/build, JSON validity, and inspect the final Draft PR diff before requesting review.

## Later backlog (not yet scheduled)

- Review Bot API end-to-end test gaps without duplicating existing coverage.
- Audit production AI history/knowledge retrieval behavior only if a reproducible gap remains; the previous finding that invocation omitted history/knowledge is stale and must not be repeated without evidence.
- Continue Telegram-style Bot API parity only after each method has a scoped contract, security review, tests, and compatibility assessment.

## Current status

- Main includes Bot API Polls via PR #302, squash merge commit `248ca9186220ff9991cc72427f7e2658d27b4d74`.
- PR #302 added `BotPoll` / `BotPollVote`, additive migration, `sendPoll` / `stopPoll`, authenticated plaintext-only voting, `poll` / `poll_answer` updates, history metadata, realtime updates, OpenAPI and HTTP-flow/service tests.
- Post-merge automation on merge commit: Worker Deploy #160 — success; Prisma Deploy #15 — success. These were repository-triggered workflows.
- Follow-up client UI is in Draft PR #303: https://github.com/masterklick1/sallam-welcome-hub/pull/303
- PR #303 adds typed poll metadata, poll cards, localized RU/EN/UZ/KK/TG controls, authenticated voting and realtime result updates. Frontend CI #718 passed on exact head `d0882d1ba1e53493df5457fc9cc654a406a0f824` (TypeScript, E2EE media tests and production build).
- PR #301 remains Draft documentation; PR #303 remains Draft implementation. Do not merge without explicit user approval.
- No manual production migration or manual deployment was performed. The post-merge workflows above were automatic repository workflows.
- Next: review PR #303 full diff and test actual poll creation/voting/close in an integrated environment; confirm realtime refresh and all five locales. Keep E2EE and ordinary message delivery untouched.
