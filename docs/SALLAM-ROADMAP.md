# SALLAM — Product & Engineering Roadmap

**Updated:** 2027-01-01  
**Repository:** `masterklick1/sallam-welcome-hub`  
**Main baseline:** `9caa06281f6ada39d28c5574597c117baccbc0bd`  
**Current active stage:** Bot API Polls — discovery/specification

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

## Current stage — Bot API Polls

### Read-only audit findings

Baseline: `main` at `9caa06281f6ada39d28c5574597c117baccbc0bd`.

- `sendPoll` and `stopPoll` are absent from the Worker Bot API method allowlists in `backend/worker/src/index.ts`.
- `backend/worker/src/lib/bot-runtime-service.ts` contains long-polling behavior but no Poll entity or poll methods.
- `sallam/public/bot-api/openapi.json` has no Poll endpoints or Poll update types; its documented update types currently include `message`, `edited_message`, `callback_query`, and `inline_query`.
- `prisma/schema.prisma` has no dedicated Poll/PollVote models. `Message` has no poll relation.
- Do not model polls as plain text or overload `BotMessageMarkup`; poll state and votes require explicit lifecycle and authorization semantics.

### Proposed scope to finalize before implementation

1. `sendPoll`: authenticated bot creates a poll message in an eligible plaintext chat.
2. Validate question and 2–10 options; define explicit bounds for question/option text and optional explanation.
3. Support single-choice and multiple-choice voting; anonymous voting is the safe default. If non-anonymous voting is supported, do not expose voter identities to bots unless the contract explicitly allows it.
4. Persist poll state separately and link it to the poll message; store votes with uniqueness on poll + voter. Define whether a voter may change their vote and how multiple-choice vote replacement works.
5. Emit `poll` update to the owning bot using the existing update queue, webhook and getUpdates paths.
6. `stopPoll`: owner bot may close only its own poll in the specified chat; return a stable final poll object and reject repeated/invalid closures safely.
7. If votes can be changed, emit `poll_answer` updates with well-defined semantics and filtering through `allowed_updates`.
8. Polls are disabled in E2EE/encrypted conversations for this stage. Do not change E2EE or attempt to encrypt poll state without a separate design.
9. Define message deletion/expiry behavior, bot removal from chat, user leaving chat, poll expiration, and concurrent vote/stop races.
10. Update OpenAPI, public docs, examples, and tests. UI/client work is separate unless required by existing SALLAM chat surfaces.

### Implementation sequence and acceptance criteria

- [x] **P0 — Contract and threat model:** initial contract implemented: 2–10 unique options, question 1–300 chars, options 1–100 chars, anonymous by default, single-choice by default, vote replacement allowed, E2EE excluded. Revisit if product requirements change.
- [ ] **P1 — Data model:** additive Prisma models/migration, FK/cascade policy, indexes and uniqueness constraints; migration SQL idempotent.
- [ ] **P2 — Service layer:** create poll, cast/replace vote through trusted authenticated human context, stop poll; authorization and transaction/race guarantees.
- [ ] **P3 — Bot API routes:** add `sendPoll` and `stopPoll` to exact method allowlists, POST rate limit and runtime dispatch; preserve token auth and existing quotas.
- [ ] **P4 — Updates:** add `poll` / `poll_answer` where applicable; preserve monotonic update IDs, allowed_updates, webhook/polling mutual exclusion, retry and acknowledgement semantics.
- [ ] **P5 — Tests:** validation boundaries, ownership, plaintext-only, anonymous privacy, single/multiple choice, duplicate/change vote, closed polls, concurrent vote/stop, queue ordering, webhook and getUpdates flows, rate-limit and malformed request cases.
- [ ] **P6 — Documentation:** OpenAPI, HTML docs and examples; update supported update types.
- [ ] **P7 — CI and review:** Worker typecheck/tests, Prisma validate/migration checks, Wrangler dry-run, frontend checks if touched, all GitHub Actions green on final SHA.
- [ ] **P8 — Draft PR:** list changed files, migration SQL, tests, CI links, known limitations. Stop before merge, production migration and deployment.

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
