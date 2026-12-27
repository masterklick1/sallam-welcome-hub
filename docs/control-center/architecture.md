# SALLAM Control Center

## Goal

Build a separate owner-only control plane for the complete SALLAM-GO product, not only bot management. The control plane must make the product observable, testable and safely operable without changing the normal messenger client or its message-delivery path.

## Deployment boundary

- Separate Cloudflare Worker: `sallam-control-center`.
- Separate UI and API surface; do not mount the panel inside the existing SALLAM client.
- Start with the Worker `workers.dev` hostname and protect the Worker itself with Cloudflare Access. A custom domain can be attached later without changing the app.
- The production SALLAM API Worker, its Durable Object, R2 binding and existing deployment workflow remain untouched by this foundation.
- Do not add a second public route to the production chat API for administrative use.

## Owner identity and access

- Cloudflare Access is the outer authentication gate.
- The Worker must independently verify the Access identity is present and that its normalized email exactly matches the configured owner allowlist.
- No trust in browser-supplied email, query parameters, local storage, or an unverified identity header.
- Fail closed when Access identity or owner configuration is missing.
- No owner credentials, API tokens, database URLs, or provider secrets in browser code or Git.

## Product coverage

The final Control Center navigation is intended to cover:

1. Overview: service health, deployment state, alerts and recent audit events.
2. Accounts: account status, registration/verification diagnostics, sessions and device metadata.
3. Conversations: direct/group metadata, membership and operational diagnostics.
4. Messaging: queue/relay health, delivery and receipt aggregates; never expose E2EE plaintext or private keys.
5. E2EE: protocol/service health and metadata-only diagnostics; never display private keys, decrypted message bodies or recovery secrets.
6. Devices: linked-device status and session/device revocation workflows, without changing the existing sync protocol.
7. Calls: signaling/TURN health, call failure categories and test results.
8. Bots: bot inventory, commands, webhook/polling status, knowledge status and synthetic tests.
9. Notifications: push registration and delivery diagnostics.
10. Media/storage: R2 usage and safe metadata checks; no unrestricted download of user files.
11. AI and translation: provider/binding health, usage and failure diagnostics.
12. Test Lab: isolated synthetic users, conversations, bot and admin; API, browser and end-to-end test runs.
13. Diagnostics: structured logs, request IDs, error groups and health checks with redaction.
14. CI/CD: GitHub Actions status, PR checks and deployment history. Merge and production deploy remain approval-gated.
15. MCP Gateway: scoped tools for reading status, running isolated tests, creating branches/PRs and proposing fixes.

## MCP and tool permissions

MCP is a separate authenticated gateway, not a direct database tunnel. Tools are grouped by permission:
- Read: health, metrics, metadata, CI status and redacted diagnostics.
- Test: run checks against isolated test accounts and test data.
- Change: create a branch, edit code, open a draft PR and rerun CI.
- Production: destructive account actions, migrations, merge, deploy, and changes that affect real users require explicit owner approval.

MCP credentials must be revocable, stored hashed, scoped and rate-limited. The gateway must record tool name, actor, scope, target and outcome in an audit log. Never log secrets or message contents.

## Data and safety boundaries

- The test lab must use dedicated synthetic accounts and synthetic content; never use real customer accounts as test fixtures.
- Production account data is minimized to operational metadata.
- No raw production message bodies, decrypted E2EE content, E2EE private keys, refresh tokens, passwords or bot API tokens are exposed in the panel or MCP.
- Admin reads and mutations are separately authorized on the server. Hiding a button is not authorization.
- Mutations require idempotency where possible, audit records and explicit confirmation for irreversible actions.
- Any database migration must be additive and idempotent, and must run only through the existing approved deployment workflow.
- Existing chat, E2EE, linked-device sync, receipts, media, and WebRTC flows are out of scope unless a separate defect and request authorize a change.

## Delivery stages

### Stage 1 — Access foundation
- Separate Worker and UI shell.
- Cloudflare Access identity validation and exact owner allowlist.
- Fail-closed behavior and automated access tests.
- No production database access and no mutations.

### Stage 2 — Read-only observability
- A narrowly scoped admin API surface.
- Service health, deployment state, counts and redacted operational diagnostics.
- First increment: poll the existing public `/ready` endpoint and show API/database readiness without direct database access.
- No message-body or cryptographic material access.

### Stage 3 — Isolated Test Lab
- Synthetic users, bot, conversations and repeatable cleanup.
- API and Playwright browser suites, with explicit test-data boundaries.

### Stage 4 — Controlled operations
- Safe owner workflows for accounts, bots, calls, notifications and service settings.
- Audit trail, confirmations, rate limits and rollback/compensation plans.

### Stage 5 — MCP Gateway
- Authenticated Streamable HTTP MCP endpoint.
- Scoped/revocable credentials and permissioned tools.
- Read/test/change tools first; production-impacting tools remain approval-gated.

### Stage 6 — Autonomous QA and repair loop
- Detect regressions, diagnose, create isolated branches, run tests, open draft PRs and monitor CI.
- Never merge or deploy without explicit owner approval.

## Acceptance criteria for Stage 1

- Requests without a verified Cloudflare Access identity are rejected.
- A valid identity outside the configured owner email is rejected.
- The configured owner can load the separate Control Center.
- No credentials or secrets are shipped to the browser.
- Automated tests cover missing identity, wrong identity, case normalization and the allowed owner.
- The existing SALLAM Worker and application behavior are not modified.
