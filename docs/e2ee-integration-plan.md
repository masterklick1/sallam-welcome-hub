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

## Non-negotiable invariants

- Fail closed: no silent plaintext fallback for an E2EE conversation.
- Never translate, index, preview, or moderate server-side plaintext in E2EE conversations.
- Never log plaintext, private keys, prekey private halves, or session state.
- Do not claim E2EE until the complete device-to-device path is verified.
- Do not apply database migrations, deploy the Worker, publish the frontend, or merge this work as part of the foundation phase.
