# SALLAM E2EE integration plan

Status: implementation foundation; not enabled in production.

## Current architecture findings

- Account authentication and linked-device sessions already exist.
- The realtime gateway authenticates a socket session and relays account-level events.
- The current realtime text path stores plaintext in `Message.text` and emits `ciphertext: null`.
- The Prisma `Message` model already has nullable `ciphertext Bytes?` and `encryptionVersion Int?` fields, but there is no device prekey directory, per-device envelope table, or client-side protocol store.
- Therefore, the existing `ciphertext` field is not evidence that E2EE is implemented. Do not route encrypted messages through the current plaintext send path.

## Protocol candidate and constraints

Evaluate `@open-e2ee/signal-protocol-sdk` as a separately versioned protocol adapter. It is a TypeScript implementation for browser and Node runtimes, with PQXDH, ratcheting, Sesame multi-device support, group messaging, and device-local state. It is an independent implementation profile: it is not affiliated with Signal Messenger and is not wire-compatible with Signal Messenger/libsignal.

Before production adoption:
1. Pin an exact package version and review the published source, security policy, protocol deviations, license, release history, and threat model.
2. Build a real browser-to-browser round trip using persistent browser storage; in-memory storage is permitted only in isolated tests.
3. Verify the exact APIs and persistence contract for identity creation, prekey publication, session establishment, encryption, decryption, multi-device linking, and revocation against the pinned package.
4. Perform a security review. Do not describe this as independently audited unless an independent audit report is obtained and reviewed.

## Required architecture

### Device-local only
- Identity private keys, signed-prekey private keys, one-time-prekey private keys, session state, and ratchet state remain in the device's local protocol store.
- Browser storage is origin-bound. The browser deployment must document same-origin script/XSS and account-compromise risks; a server must never receive private key material.
- A newly linked device creates its own protocol registration and keys. Account QR pairing must authorize the account/device link, not copy private keys through the backend.
- Revoking a device must revoke its server-side device registration and stop future envelope delivery. It cannot erase plaintext or keys already copied by that device.

### Server-side public directory and delivery
- Authenticated device-key publication endpoint: accept only bounded, versioned public identity/prekey material; validate shape, ownership, signatures, key IDs, and limits.
- Authenticated directory endpoint: return active devices and public prekey bundles for a conversation member. Never return private key material.
- Envelope submission endpoint: validate sender session/device ownership, conversation membership, recipient-device membership, envelope version, size limits, and idempotency.
- Persist one ciphertext envelope per recipient device. Do not put plaintext in logs, analytics, previews, notifications, translation requests, or database columns.
- Delivery/acknowledgement is per device. A user's account-level receipt is derived from the device receipts under an explicitly chosen policy.
- Realtime notifications contain only envelope identifiers and routing metadata; clients fetch ciphertext and decrypt locally.

### Data model direction (migration not yet created)
- `DeviceCryptoIdentity`: deviceId unique FK, protocolVersion, publicIdentityKey, identityFingerprint, publishedAt, revokedAt.
- `DevicePreKey`: deviceId, keyKind (signed/one-time/kem), publicKey, signature, keyId, expiresAt, consumedAt; unique per device/keyKind/keyId.
- `MessageEnvelope`: messageId, recipientDeviceId, senderDeviceId, protocolVersion, envelopeType, ciphertext, createdAt, deliveredAt, readAt; unique messageId/recipientDeviceId.
- Add strict indexes and FK cascade rules; do not overload the existing account-level `MessageReceipt` table with per-device protocol state.

## Safe rollout sequence

1. SDK spike and persistent browser-store round trip in a test-only harness.
2. Backend public-key directory and per-device envelope schema/API, behind a feature flag.
3. Client encrypt/decrypt adapter and device-key lifecycle.
4. Route E2EE messages through a new envelope-only path; preserve legacy plaintext chats as an explicitly separate mode.
5. Add end-to-end tests for first contact, reply, replay rejection, duplicate delivery, offline device catch-up, two devices per account, device revocation, key rotation, and corrupted envelopes.
6. Enable only for test accounts after all checks pass; production enablement requires a separate explicit release decision.


## Repository-specific integration findings

The active SALLAM client is the Vite/React application under `sallam/`; the similarly named standalone prototype has its own package manifest. The active SALLAM API base is the deployed Worker at `sallam-api.masterklick1.workers.dev`. The current SALLAM client still contains the existing Tinode integration, so the E2EE work must not replace or remove Tinode paths as part of this change.

The current SALLAM message flow has these concrete plaintext boundaries:

- `sendSallamMessageRealtime()` sends `{ type: "send_message", text }` over the authenticated WebSocket.
- `SallamUserGateway.handleSend()` reads `command.text`, may call server-side `translateText()`, relays a message object with `text` and `ciphertext: null`, then persists `text` using `persistRealtimeMessage()`.
- The HTTP API also exposes `sendSallamMessage({ text })`; the HTTP and realtime paths must be treated together or one becomes a plaintext bypass.
- `SallamMessage`, sync/history responses, chat previews, reply previews, and realtime message events currently expose `text`. E2EE payloads must be represented explicitly and decrypted before they enter the existing UI message model.
- `Device` already has a stable per-user installation record and `Session` is tied to a device. This is the authoritative join for device-key ownership; a separate crypto identity must not invent a second device identity.
- Current realtime fanout is account-level (recipient user IDs), while E2EE delivery needs recipient device IDs and per-device envelope state. The existing gateway's account-level receipt model cannot be treated as a device delivery ledger.
- Message translation, server-generated previews, and quoted reply text are incompatible with E2EE unless performed on the client after local decryption. Translation requests must never receive E2EE plaintext from the Worker.

## Protocol adapter decision gate

Do not yet add the SDK to the production client dependencies. First create an isolated protocol spike with a pinned SDK version and a mock/self-hosted relay adapter. Verify that two independently created browser identities can establish a session, encrypt/decrypt, persist and reload ratchet state, and reject replay/corruption. The spike must not use the vendor-hosted relay, production user accounts, or production message APIs.

The SDK's browser storage adapter and self-hosted relay contract must be reviewed from the exact pinned release source before implementation. If the required adapter cannot be implemented and tested against the current Worker runtime, stop and reassess the protocol rather than introducing an unverified crypto abstraction.

## API migration constraints

- Add versioned E2EE endpoints alongside existing endpoints; do not silently reinterpret the existing `text` field.
- The new send command must contain ciphertext envelope metadata only; reject any E2EE command containing plaintext fields.
- The server must resolve and validate recipient devices from active conversation membership and active device registrations; clients must not be allowed to submit arbitrary recipient-device IDs.
- Persist message metadata separately from per-device ciphertext envelopes. Keep the existing user-level receipt API compatible while adding an independent device-envelope delivery state.
- For E2EE messages, server responses and realtime events must omit `text`, `originalText`, and translated plaintext fields. Chat previews should use a neutral encrypted-message label until the receiving client decrypts locally.
- Legacy plaintext conversations remain on their current path until a conversation is explicitly upgraded. A conversation must never mix plaintext and E2EE messages silently.
- A newly linked device must publish its own public identity/prekeys before it can receive E2EE messages. If no valid bundle exists for any active recipient device, sending must fail with a clear recoverable error; never downgrade automatically.


## Pinned SDK relay-contract review (15.2.x)

The current published adapter contract is substantially larger than a simple prekey-and-envelope API. `SignalProtocolRelayServer` extends `KeyRotationService` and includes envelope send/subscribe/acknowledgement, connection-state events, device registration/removal, account-level composite identity provisioning and compare-and-swap rotation, EC and KEM prekey inventory/publication/atomic consumption, active-device lookup, and required group-state methods. Optional sealed-sender and ZK methods gate additional features.

Integration consequences for SALLAM:

- The SDK relay uses numeric device slots (primary plus linked slots) and server-owned allocation. SALLAM currently uses UUID `Device.id` values. The adapter must maintain a server-owned, transactional mapping between SALLAM device UUIDs and SDK device slots; clients must never choose the slot.
- The SDK expects an account-level canonical composite identity with per-device protocol registrations and both EC and KEM prekey lifecycle. The proposed simple `DeviceCryptoIdentity`/generic-prekey sketch above is not yet a sufficient schema specification.
- Prekey bundle fetch must atomically claim one-time EC and KEM prekeys. A read-then-delete sequence is explicitly unsafe under concurrency.
- Envelope subscriptions must acknowledge only after client processing succeeds; durable envelopes must remain available for retry after a decryption/storage failure. The SDK also defines stable envelope IDs and retry-request envelopes.
- A complete custom adapter includes group-state transport methods even if SALLAM initially enables only direct chats. Do not use unsafe type casts or fake successful implementations for unused required methods. Either implement the full required contract correctly or select a narrower protocol implementation with a smaller, reviewed interface.
- The SDK's local store is itself a security-critical persistence boundary: it includes ratchet/session state, device state, trust decisions, message records, send logs, receive-work compare-and-set, and atomic trust commits. The browser store must be persistent and conformant; `inMemoryStore()` is test-only.
- The documented browser stores are IndexedDB and OPFS/SQLite. OPFS requires a CSP allowance for `wasm-unsafe-eval`; IndexedDB is the fallback where OPFS is unavailable. Neither protects decrypted page data from malicious same-origin scripts.

Decision: keep this SDK as a candidate, not an approved dependency. Before implementation, compare the full required adapter surface and browser storage constraints against SALLAM's existing Worker, PostgreSQL schema, and current deployment CSP. The SDK's current 15.2.x contract must be pinned to an exact release and checked against that release's source, not assumed from the moving `main` branch.


## Isolated protocol spike result

A test-only spike now pins `@open-e2ee/signal-protocol-sdk@15.2.0` under `e2ee-spike/`, outside the production SALLAM client dependency graph.

The isolated CI job has completed these checks successfully on the latest tested commit:
- TypeScript type-check of the spike.
- Two independent in-memory device identities.
- Recipient-side public PQXDH bundle construction (identity + signed EC prekey + ML-KEM last-resort prekey).
- Session establishment, encrypted first message, local decryption, and a second ratcheted message.
- IndexedDB-backed device identity survives closing the first client/store and opening a new store/client; public identity key and registration ID remain unchanged.

This is a meaningful protocol and persistence smoke test, but it is not a browser-to-browser network test. The two protocol clients run in one Node test process, and IndexedDB is exercised through `fake-indexeddb`. It does not yet validate real browser origin isolation, persistent session/ratchet restoration, or a self-hosted relay. Those remain explicit gates. No production SALLAM code, Worker, database, or deployment was changed.

## Non-negotiable invariants

- Fail closed: no silent plaintext fallback for an E2EE conversation.
- Never translate, index, preview, or moderate server-side plaintext in E2EE conversations.
- Never log plaintext, private keys, prekey private halves, or session state.
- Do not claim E2EE until the complete device-to-device path is verified.
- Do not apply database migrations, deploy the Worker, publish the frontend, or merge this work as part of the foundation phase.
