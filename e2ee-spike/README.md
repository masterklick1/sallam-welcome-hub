# SALLAM E2EE protocol spike

This directory is an isolated, test-only protocol experiment. It is not imported by the SALLAM application and does not change the production Worker, API, database, or message path.

## What it verifies

- Two independently initialized protocol clients create separate device-local identities.
- A recipient publishes only a public PQXDH bundle to the test initiator.
- The initiator establishes a session and encrypts a message.
- The recipient decrypts it locally.
- A second message verifies that the ratchet session advances.

The test uses the SDK's in-memory storage and a locally passed public bundle. It does not contact a hosted relay, production SALLAM API, or any user account. In-memory storage is strictly test-only.

## Run

Node.js 20.19+:

```sh
npm install
npm test
npm run typecheck
```

## Deliberate limits

A passing test proves only the SDK's local cryptographic round trip. It does not prove persistent browser storage, self-hosted relay behavior, per-device fanout, offline delivery, revocation, or production security. Those remain separate gates before any SALLAM integration.
