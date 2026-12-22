# SALLAM E2EE protocol spike

This directory is an isolated, test-only protocol experiment. It is not imported by the SALLAM application and does not change the production Worker, API, database, or message path.

## What it verifies

- Two independently initialized protocol clients create separate device-local identities.
- A recipient publishes only a public PQXDH bundle to the test initiator.
- The initiator establishes a session and encrypts a message.
- The recipient decrypts it locally.
- A second message verifies that the ratchet session advances.
- IndexedDB persistence tests close and recreate the sender, then continue the same session.
- A separate IndexedDB persistence test closes and recreates the recipient, then decrypts the next message in the same session.
- A Playwright test launches two isolated Chromium browser contexts, exchanges a public prekey bundle and ciphertext, reloads each browser device, and verifies that the same session continues.
- A test-only SALLAM client wrapper maps server-assigned device slots, EC/KEM prekeys, per-device ciphertext envelopes, pending delivery, and acknowledgement to the SDK. Its relay contract test exchanges messages in both directions.

The protocol round-trip uses in-memory storage only for isolated peers. Persistence and browser tests use the SDK's IndexedDB store for each persistent device. The browser test uses separate browser contexts, so each device has an independent origin storage partition. Messages are passed through the Playwright test runner as a local test transport; no hosted relay, production SALLAM API, or user account is contacted. In-memory storage is strictly test-only.

## Run

Node.js 22:

```sh
npm install
npm run typecheck
npm test
npx playwright install chromium
npm run test:browser
```

## Deliberate limits

Passing tests prove local protocol behavior, IndexedDB ratchet restoration, a real Chromium two-context exchange with reloads, and the test relay adapter's EC/KEM envelope mapping. They do not prove a deployed self-hosted relay, production per-device fanout, offline delivery against the live Worker, device revocation, key rotation, group messaging, encrypted attachments, or production security. Those remain separate gates before any SALLAM integration.
