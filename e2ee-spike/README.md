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

The protocol round-trip uses in-memory storage only for isolated peers. Persistence tests use the SDK's IndexedDB store for the device being restarted. The test does not contact a hosted relay, production SALLAM API, or any user account. In-memory storage is strictly test-only.

The SDK IndexedDB adapter uses one fixed database name per browser origin. The tests therefore exercise one persistent identity at a time; they do not pretend that two independent IndexedDB stores in the same origin are isolated devices.

## Run

Node.js 22:

```sh
npm install
npm run typecheck
npm test
```

## Deliberate limits

A passing test proves local protocol and IndexedDB ratchet restoration in the test runtime. It does not prove real-browser isolation, self-hosted relay behavior, per-device fanout, offline delivery, revocation, key rotation, or production security. Those remain separate gates before any SALLAM integration.
